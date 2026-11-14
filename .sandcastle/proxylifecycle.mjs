import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { checkForwards } from "./forwards.mjs";

export const PROXY_LABEL = "runpi.credproxy";
export const PROXY_LABEL_STAGE = "stage1";
export const PROXY_LABEL_START = "runpi.credproxy-start";
export const NETWORK_ALIAS = "llmproxy";
export const KEYLESS_SENTINEL = "no key required";
export const HAPROXY_IMAGE = "haproxy:3.4-alpine";
export const HAPROXY_MIN_VERSION = "2.5";
export const DEFAULT_STORE_DIR = join(homedir(), ".sandcastle-secrets");
export const DEFAULT_PORT_BASE = 8081;
export const REAP_MIN_AGE_MS = 15 * 60_000;
const STATE_PROBE_FMT = "{{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} err={{.State.Error}}";
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "host.docker.internal"]);
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function resolveStoreDir(explicit) {
  return explicit || process.env.RPI_PROXY_STORE_DIR || DEFAULT_STORE_DIR;
}

const ALLOWED_POST_PATHS = ["/v1/chat/completions", "/v1/completions"];
const ALLOWED_GET_PATHS = ["/v1/models"];
const ALLOWED_GET_PATHS_LOCAL = ["/health", "/props"];

export class ProxyConfigError extends Error {}

function isQuotedEnvValue(value) {
  if (value.length < 2) return false;
  const first = value[0];
  return (first === '"' || first === "'") && first === value[value.length - 1];
}

function unquoteEnvValue(value) {
  if (!isQuotedEnvValue(value)) return value;
  return value.slice(1, -1);
}

function parseEnvLine(line) {
  const eq = line.indexOf("=");
  if (eq <= 0) return null;
  const key = line.slice(0, eq).trim();
  if (!key) return null;
  return { key, value: unquoteEnvValue(line.slice(eq + 1).trim()) };
}

export function parseEnvText(text) {
  const out = {};
  for (const rawLine of String(text ?? "").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const entry = parseEnvLine(line);
    if (entry) out[entry.key] = entry.value;
  }
  return out;
}

export function isLocalUpstream(upstreamUrl) {
  let host = "";
  try {
    host = new URL(upstreamUrl).hostname.toLowerCase();
  } catch {
    throw new ProxyConfigError(`upstream '${upstreamUrl}' is not a valid URL`);
  }
  if (LOCAL_HOSTNAMES.has(host)) return true;
  return /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host);
}

export function assignPorts(providerNames, portBase = DEFAULT_PORT_BASE) {
  const sorted = [...providerNames].sort();
  const ports = {};
  sorted.forEach((name, i) => {
    ports[name] = portBase + i;
  });
  return ports;
}

function requireProvidersMap(modelsDoc) {
  const providers = modelsDoc?.providers;
  if (providers === null || typeof providers !== "object" || Array.isArray(providers)) {
    throw new ProxyConfigError("models.json has no providers object");
  }
  return providers;
}

function requireProviderBaseUrl(name, p) {
  const baseUrl = p?.baseUrl;
  if (typeof baseUrl !== "string" || !baseUrl) {
    throw new ProxyConfigError(`provider '${name}' has no baseUrl — cannot pin an upstream`);
  }
  return baseUrl;
}

function providerUpstreamHost(name, baseUrl) {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    throw new ProxyConfigError(`provider '${name}' baseUrl '${baseUrl}' is not a valid URL`);
  }
}

function refuseProxyAliasHost(name, host) {
  if (host !== NETWORK_ALIAS) return;
  throw new ProxyConfigError(`provider '${name}' baseUrl already points at the proxy (${NETWORK_ALIAS}) — models.json is already migrated; restore the original baseUrl or delete the store and re-derive from a pre-migration models.json`);
}

function providerApiKeyEnv(name, p) {
  const apiKey = typeof p.apiKey === "string" ? p.apiKey : "";
  if (!apiKey || apiKey === KEYLESS_SENTINEL) return null;
  const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(apiKey);
  if (!m) {
    throw new ProxyConfigError(`provider '${name}' apiKey is neither an env reference nor the keyless sentinel — refusing (literal keys must never be copied)`);
  }
  return m[1];
}

function deriveProviderEntry(name, p, port) {
  const baseUrl = requireProviderBaseUrl(name, p);
  const host = providerUpstreamHost(name, baseUrl);
  refuseProxyAliasHost(name, host);
  return {
    port,
    upstream: baseUrl,
    apiKeyEnv: providerApiKeyEnv(name, p),
    local: isLocalUpstream(baseUrl),
  };
}

export function deriveStoreFromModels(modelsDoc, opts = {}) {
  const providers = requireProvidersMap(modelsDoc);
  const names = Object.keys(providers);
  if (names.length === 0) throw new ProxyConfigError("models.json declares zero providers — nothing to proxy");
  const portBase = opts.portBase ?? DEFAULT_PORT_BASE;
  const ports = assignPorts(names, portBase);
  const entries = {};
  for (const name of names) {
    entries[name] = deriveProviderEntry(name, providers[name] ?? {}, ports[name]);
  }
  return {
    version: 1,
    image: opts.image ?? HAPROXY_IMAGE,
    portBase,
    providers: entries,
  };
}

export function proxyModelsDoc(modelsDoc, store) {
  const out = JSON.parse(JSON.stringify(modelsDoc));
  for (const [name, p] of Object.entries(out.providers)) {
    const entry = store.providers[name];
    if (!entry) {
      throw new ProxyConfigError(`store has no entry for provider '${name}' — re-derive the store or add the provider to it, then re-run migrate`);
    }
    p.baseUrl = `http://${NETWORK_ALIAS}:${entry.port}/v1`;
    if (entry.apiKeyEnv) p.apiKey = KEYLESS_SENTINEL;
  }
  return out;
}

function parseStoreJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new ProxyConfigError(`${file} is not valid JSON (${e.message})`);
  }
}

function hasProvidersObject(doc) {
  return doc !== null && typeof doc === "object" && doc.providers !== null && typeof doc.providers === "object";
}

function isVersion1StoreDoc(doc) {
  return hasProvidersObject(doc) && doc.version === 1;
}

function readStoreDoc(file) {
  if (!existsSync(file)) {
    throw new ProxyConfigError(`no provider store at ${file} — run bin/bootstrap-store.sh once (fresh host: it prompts for the provider keys and GH_TOKEN and writes the store) or bin/migrate-proxy-stage1.sh (a host with an old .sandcastle/.env: it moves the provider keys into the store and pins the upstreams)`);
  }
  const doc = parseStoreJson(file);
  if (!isVersion1StoreDoc(doc)) {
    throw new ProxyConfigError(`${file} is not a version-1 provider store — re-derive it with bin/migrate-proxy-stage1.sh`);
  }
  if (Object.keys(doc.providers).length === 0) throw new ProxyConfigError(`${file} declares zero providers`);
  return doc;
}

function refuseProviderUpstream(file, name, entry) {
  let upstreamUrl;
  try {
    upstreamUrl = new URL(entry.upstream);
  } catch {
    throw new ProxyConfigError(`${file}: provider '${name}' upstream '${entry.upstream}' is not a valid URL`);
  }
  if (upstreamUrl.protocol !== "https:" && upstreamUrl.protocol !== "http:") {
    throw new ProxyConfigError(`${file}: provider '${name}' upstream must be an http:// or https:// URL (got '${upstreamUrl.protocol}')`);
  }
}

function refuseProviderPort(file, name, entry) {
  if (!Number.isInteger(entry?.port) || entry.port < 1024 || entry.port > 65535) {
    throw new ProxyConfigError(`${file}: provider '${name}' has an invalid port`);
  }
}

function refuseProviderLocalFlag(file, name, entry) {
  if (entry.local !== undefined && typeof entry.local !== "boolean") {
    throw new ProxyConfigError(`${file}: provider '${name}' local must be true or false (got ${JSON.stringify(entry.local)}) — bare booleans in providers.json; the upstream scheme chooses TLS, this flag does not`);
  }
}

function refuseProviderApiKeyEnv(file, name, entry) {
  if (entry.apiKeyEnv === undefined || entry.apiKeyEnv === null) return;
  if (typeof entry.apiKeyEnv !== "string" || !ENV_NAME_RE.test(entry.apiKeyEnv)) {
    throw new ProxyConfigError(`${file}: provider '${name}' apiKeyEnv must be a NAME-shaped env identifier or null (got ${JSON.stringify(entry.apiKeyEnv)}) — it becomes a \${NAME} placeholder in the generated config and an --env-file variable name`);
  }
}

function refuseProviderShape(file, name, entry) {
  if (typeof entry?.upstream !== "string" || !entry.upstream) {
    throw new ProxyConfigError(`${file}: provider '${name}' has no upstream`);
  }
  refuseProviderUpstream(file, name, entry);
  refuseProviderPort(file, name, entry);
  refuseProviderLocalFlag(file, name, entry);
  refuseProviderApiKeyEnv(file, name, entry);
}

export function loadStore(storeDir) {
  const file = join(resolveStoreDir(storeDir), "providers.json");
  const doc = readStoreDoc(file);
  for (const [name, entry] of Object.entries(doc.providers)) {
    refuseProviderShape(file, name, entry);
  }
  return doc;
}

export function loadKeys(storeDir) {
  storeDir = resolveStoreDir(storeDir);
  const file = join(storeDir, "provider-keys.env");
  if (!existsSync(file)) {
    throw new ProxyConfigError(`no provider key file at ${file} — run bin/migrate-proxy-stage1.sh (it writes the keys there, 0600, outside the repo tree)`);
  }
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) {
    throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
  }
  const keys = parseEnvText(readFileSync(file, "utf8"));
  for (const [k, v] of Object.entries(keys)) {
    if (!v) throw new ProxyConfigError(`${file}: ${k} has an empty value`);
  }
  return keys;
}

const CONFIG_HEADER_LINES = [
  "global",
  "  log stdout format raw local0",
  "  maxconn 256",
  "  expose-experimental-directives",
  "",
  "defaults",
  "  log global",
  "  mode http",
  "  option httplog",
  "  option dontlognull",
  "  timeout http-request 10s",
  "  timeout connect 10s",
  "  timeout client 10m",
  "  timeout server 10m",
];

function listenerUpstream(name, entry) {
  const upstream = new URL(entry.upstream);
  if (upstream.protocol !== "https:" && upstream.protocol !== "http:") {
    throw new ProxyConfigError(`provider '${name}' upstream must be an http:// or https:// URL (got '${upstream.protocol}')`);
  }
  return upstream;
}

function listenerAuth(name, entry, keys) {
  if (!entry.apiKeyEnv) return null;
  const value = keys?.[entry.apiKeyEnv];
  if (!value || !String(value).trim()) {
    throw new ProxyConfigError(`provider '${name}' needs a non-empty ${entry.apiKeyEnv} in the provider key file — re-run bin/migrate-proxy-stage1.sh`);
  }
  return entry.apiKeyEnv;
}

function listenerPlan(name, entry, keys) {
  const upstream = listenerUpstream(name, entry);
  const tls = upstream.protocol === "https:";
  return {
    name,
    port: entry.port,
    listenName: `p_${name.replace(/[^A-Za-z0-9_-]/g, "_")}`,
    upstream,
    tls,
    upstreamPort: upstream.port || (tls ? "443" : "80"),
    hostHeaderValue: upstream.port ? `${upstream.hostname}:${upstream.port}` : upstream.hostname,
    getPaths: isLocalUpstream(entry.upstream) ? [...ALLOWED_GET_PATHS, ...ALLOWED_GET_PATHS_LOCAL] : ALLOWED_GET_PATHS,
    apiKeyEnv: listenerAuth(name, entry, keys),
  };
}

function renderListenerAuthLines(lines, plan) {
  if (!plan.apiKeyEnv) {
    lines.push("  http-request del-header Authorization");
    lines.push("  http-request del-header x-api-key");
    return;
  }
  lines.push(`  http-request set-header Authorization "Bearer \${${plan.apiKeyEnv}}"`);
  lines.push("  http-request del-header x-api-key");
}

function renderServerLine(plan) {
  const target = `${plan.upstream.hostname}:${plan.upstreamPort}`;
  if (!plan.tls) return `  server upstream ${target}`;
  return `  server upstream ${target} ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(${plan.upstream.hostname})`;
}

function renderListenerLines(plan) {
  const lines = [
    "",
    `listen ${plan.listenName}`,
    `  bind *:${plan.port}`,
    "  http-request normalize-uri fragment-strip",
    "  http-request normalize-uri percent-decode-unreserved strict",
    "  http-request normalize-uri path-merge-slashes",
    "  http-request normalize-uri path-strip-dot",
    "  http-request normalize-uri path-strip-dotdot full",
    "  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }",
    "  http-request deny deny_status 403 if !METH_POST !METH_GET",
    `  http-request deny deny_status 403 if METH_POST ${ALLOWED_POST_PATHS.map((p) => `!{ path_reg ^${p}$ }`).join(" ")}`,
    `  http-request deny deny_status 403 if METH_GET ${plan.getPaths.map((p) => `!{ path_reg ^${p}$ }`).join(" ")}`,
    "  http-request del-header X-Forwarded- -m beg",
    "  http-request del-header Forwarded",
    `  http-request set-header Host ${plan.hostHeaderValue}`,
  ];
  renderListenerAuthLines(lines, plan);
  lines.push(renderServerLine(plan));
  return lines;
}

export function haproxyConfig(store, keys) {
  const plans = Object.entries(store.providers).map(([name, entry]) => listenerPlan(name, entry, keys));
  const lines = [...CONFIG_HEADER_LINES];
  for (const plan of plans) lines.push(...renderListenerLines(plan));
  lines.push("");
  return lines.join("\n");
}

function haproxyVersionText(tool, pathOverride) {
  const cmd = tool === "docker" ? "docker" : "haproxy";
  const args = tool === "docker" ? ["run", "--rm", HAPROXY_IMAGE, "haproxy", "-v"] : ["-v"];
  const r = spawnSync(cmd, args, { encoding: "utf8", env: envWithOptionalPath(pathOverride) });
  if (r.error || r.status !== 0) return undefined;
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

function haproxyVersionAtLeast(versionText) {
  const m = /version\s+(\d+)\.(\d+)/i.exec(versionText ?? "");
  if (!m) return undefined;
  const [minMajor, minMinor] = HAPROXY_MIN_VERSION.split(".").map(Number);
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

function redactExpandedValues(text, envMap) {
  let out = text ?? "";
  for (const [name, value] of Object.entries(envMap)) {
    if (typeof value === "string" && value.length >= 8) {
      out = out.split(value).join(`<redacted:${name}>`);
    }
  }
  return out;
}

function envWithOptionalPath(pathOverride) {
  return pathOverride !== undefined ? { ...process.env, PATH: pathOverride } : process.env;
}

function certifiedVersion(versionText) {
  return (/version\s+([^\s,]+)/i.exec(versionText) ?? ["", "?"])[1];
}

function validateWithLocalHaproxy(configText, opts, localVersion) {
  const parsed = haproxyVersionAtLeast(localVersion);
  if (parsed === undefined) {
    throw new ProxyConfigError(`could not read the local haproxy version — refusing to certify (normalize-uri needs >= ${HAPROXY_MIN_VERSION}); output was: ${localVersion.trim().split("\n")[0]}`);
  }
  if (parsed === false) {
    throw new ProxyConfigError(`local haproxy is too old for this config: found ${(/version\s+\S+/i.exec(localVersion) ?? ["unknown version"])[0]} — normalize-uri needs >= ${HAPROXY_MIN_VERSION}; upgrade haproxy or re-run validate with colima running so the pinned ${HAPROXY_IMAGE} image validates instead`);
  }
  const dir = mkdtempSync(join(tmpdir(), "rpi-proxy-validate-"));
  const file = join(dir, "haproxy.cfg");
  writeFileSync(file, configText, { mode: 0o600 });
  const extraEnv = opts.envFile ? parseEnvText(readFileSync(opts.envFile, "utf8")) : {};
  const r = spawnSync("haproxy", ["-c", "-f", file], { encoding: "utf8", env: { ...envWithOptionalPath(opts.path), ...extraEnv } });
  rmSync(dir, { recursive: true, force: true });
  if (r.status !== 0) {
    throw new ProxyConfigError(`haproxy -c rejected the generated config:\n${redactExpandedValues(`${(r.stdout ?? "")}${r.stderr ?? ""}`, extraEnv)}`);
  }
  return { tool: "haproxy", version: certifiedVersion(localVersion) };
}

function validateWithDocker(configText, opts, dockerVersion) {
  if (haproxyVersionAtLeast(dockerVersion) !== true) {
    throw new ProxyConfigError(`${HAPROXY_IMAGE} version unreadable or below the ${HAPROXY_MIN_VERSION} floor — pull a newer image or pin a newer tag; reported: ${dockerVersion.trim().split("\n")[0]}`);
  }
  const runArgs = ["run", "--rm", "-i", "--add-host", "host.docker.internal:host-gateway"];
  if (opts.envFile) runArgs.push("--env-file", opts.envFile);
  runArgs.push(HAPROXY_IMAGE, "haproxy", "-c", "-f", "/dev/stdin");
  const r = spawnSync("docker", runArgs, { encoding: "utf8", input: configText, env: envWithOptionalPath(opts.path) });
  if (r.status !== 0) {
    const dockerEnv = opts.envFile ? parseEnvText(readFileSync(opts.envFile, "utf8")) : {};
    throw new ProxyConfigError(`haproxy -c (${HAPROXY_IMAGE}) rejected the generated config:\n${redactExpandedValues(`${(r.stdout ?? "")}${r.stderr ?? ""}`, dockerEnv)}`);
  }
  return { tool: "docker", version: certifiedVersion(dockerVersion) };
}

export function haproxyValidate(configText, opts = {}) {
  const pathOverride = opts.path;
  const localVersion = haproxyVersionText("haproxy", pathOverride);
  if (localVersion !== undefined) return validateWithLocalHaproxy(configText, opts, localVersion);
  const dockerVersion = haproxyVersionText("docker", pathOverride);
  if (dockerVersion !== undefined) return validateWithDocker(configText, opts, dockerVersion);
  throw new ProxyConfigError("cannot validate the proxy config: no haproxy on PATH and docker unavailable — install haproxy (brew install haproxy) or start colima, then re-run validate (validate is an explicit acceptance step; the launcher preflight never needs it)");
}

function dockerCliError(args, result, binary) {
  const detail = binary ? (result.stderr || Buffer.alloc(0)).toString("utf8") : (result.stderr || result.stdout || "").trim();
  const err = new ProxyConfigError(`docker ${args[0]} failed: ${detail}`);
  err.dockerArgs = args;
  return err;
}

function dockerCli(args) {
  const binary = args[0] === "cp" && args[args.length - 1] === "-";
  const r = spawnSync("docker", args, binary ? {} : { encoding: "utf8" });
  if (r.status !== 0) throw dockerCliError(args, r, binary);
  return binary ? r.stdout.toString("latin1") : (r.stdout ?? "");
}

function dockerOut(runDocker, args) {
  try {
    return runDocker(args);
  } catch (e) {
    return "";
  }
}

function labelValue(runDocker, inspectArgs, labelPath, label) {
  const out = dockerOut(runDocker, [...inspectArgs, "--format", `{{index ${labelPath} "${label}"}}`]).trim();
  if (out === "") return Number.NaN;
  const n = Number(out);
  return Number.isFinite(n) ? n : Number.NaN;
}

function reapAgePassed(runDocker, inspectArgs, labelPath, now, minAgeMs) {
  const started = labelValue(runDocker, inspectArgs, labelPath, PROXY_LABEL_START);
  return Number.isFinite(started) && now / 1000 - started >= minAgeMs / 1000;
}

function reapedContainerIds(runDocker, now, minAgeMs) {
  const ps = dockerOut(runDocker, ["ps", "-a", "--filter", `label=${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--format", "{{.ID}}|{{.State}}"]);
  const removed = [];
  for (const line of ps.split("\n")) {
    if (!line.trim()) continue;
    const [id, state] = line.split("|");
    if (state === "running") continue;
    if (!reapAgePassed(runDocker, ["inspect", id], ".Config.Labels", now, minAgeMs)) continue;
    try {
      runDocker(["rm", "-f", id]);
      removed.push(id);
    } catch {
    }
  }
  return removed;
}

function reapEmptyNetworks(runDocker, now, minAgeMs) {
  const nets = dockerOut(runDocker, ["network", "ls", "--filter", `label=${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--format", "{{.Name}}"]);
  const removed = [];
  for (const name of nets.split("\n")) {
    if (!name.trim()) continue;
    if (!reapAgePassed(runDocker, ["network", "inspect", name], ".Labels", now, minAgeMs)) continue;
    const members = dockerOut(runDocker, ["network", "inspect", name, "--format", "{{len .Containers}}"]).trim();
    if (members !== "0") continue;
    try {
      runDocker(["network", "rm", name]);
      removed.push(name);
    } catch {
    }
  }
  return removed;
}

export function reapOrphans(opts = {}) {
  const runDocker = opts.docker ?? dockerCli;
  const minAgeMs = opts.minAgeMs ?? REAP_MIN_AGE_MS;
  const now = Date.now();
  return {
    containers: reapedContainerIds(runDocker, now, minAgeMs),
    networks: reapEmptyNetworks(runDocker, now, minAgeMs),
  };
}

function writeStore(storeDir, store, keys) {
  mkdirSync(storeDir, { recursive: true });
  chmodSync(storeDir, 0o700);
  const storeFile = join(storeDir, "providers.json");
  writeFileSync(storeFile, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
  chmodSync(storeFile, 0o600);
  writeKeysFile(storeDir, keys);
}

function writeKeysFile(storeDir, keys) {
  const keysFile = join(storeDir, "provider-keys.env");
  const keyLines = Object.entries(keys).map(([k, v]) => `${k}=${v}`);
  writeFileSync(keysFile, keyLines.join("\n") + "\n", { mode: 0o600 });
  chmodSync(keysFile, 0o600);
}

function loadStoreWithKeys(storeDir) {
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  for (const [name, entry] of Object.entries(store.providers)) {
    if (entry.apiKeyEnv && !keys[entry.apiKeyEnv]) {
      throw new ProxyConfigError(`provider '${name}' needs ${entry.apiKeyEnv} in ${join(storeDir, "provider-keys.env")} — re-run bin/migrate-proxy-stage1.sh`);
    }
  }
  return { store, keys };
}

function createRunIdentity() {
  const runId = randomUUID().slice(0, 8);
  const networkName = `rpi-proxy-${runId}`;
  const started = String(Math.floor(Date.now() / 1000));
  return { runId, networkName, containerName: networkName, started };
}

function writeGeneratedConfig(store, keys) {
  const configDir = mkdtempSync(join(tmpdir(), "rpi-proxy-"));
  chmodSync(configDir, 0o700);
  const cfgPath = join(configDir, "haproxy.cfg");
  const cfgText = haproxyConfig(store, keys);
  writeFileSync(cfgPath, cfgText, { mode: 0o644 });
  chmodSync(cfgPath, 0o644);
  return { configDir, cfgPath, cfgText };
}

function removeConfigDir(configDir) {
  try {
    rmSync(configDir, { recursive: true, force: true });
  } catch {
  }
}

function makeTeardown(runDocker, { containerName, networkName, configDir }) {
  let tornDown = false;
  return async () => {
    if (tornDown) return;
    tornDown = true;
    try {
      runDocker(["rm", "-f", containerName]);
    } catch (e) {
      process.stderr.write(`credproxy: sidecar removal failed (${e.message}) — the reaper collects it\n`);
    }
    try {
      runDocker(["network", "rm", networkName]);
    } catch (e) {
      process.stderr.write(`credproxy: network removal failed (${e.message}) — the reaper collects it\n`);
    }
    removeConfigDir(configDir);
  };
}

function verifyCopiedConfig(runDocker, containerName, cfgText) {
  const tarText = runDocker(["cp", `${containerName}:/usr/local/etc/haproxy/haproxy.cfg`, "-"]);
  const entry = tarEntrySha256(Buffer.from(tarText, "latin1"));
  if (!entry || entry.sha !== createHash("sha256").update(cfgText).digest("hex")) {
    throw new ProxyConfigError(`config copy verification failed: bytes inside ${containerName} do not match the generated config (container ${entry ? `${entry.name}: ${entry.bytes} bytes` : "tar stream unreadable"})`);
  }
  if ((entry.mode & 0o004) !== 0o004) {
    throw new ProxyConfigError(`config copy inside ${containerName} is not other-readable (mode ${entry.mode ? entry.mode.toString(8) : "?"}, uid ${entry.uid}, gid ${entry.gid}) — the image runs haproxy as a non-root user; regenerate rather than hand-patch`);
  }
}

async function startSidecar(runDocker, { storeDir, store, containerName, networkName, started, cfgPath, cfgText, configDir }) {
  runDocker([
    "create",
    "--name", containerName,
    "--network", networkName,
    "--network-alias", NETWORK_ALIAS,
    "--label", `${PROXY_LABEL}=${PROXY_LABEL_STAGE}`,
    "--label", `${PROXY_LABEL_START}=${started}`,
    "--add-host", "host.docker.internal:host-gateway",
    "--env-file", join(storeDir, "provider-keys.env"),
    "--entrypoint", "haproxy",
    store.image ?? HAPROXY_IMAGE,
    "-f", "/usr/local/etc/haproxy/haproxy.cfg", "-db",
  ]);
  runDocker(["cp", cfgPath, `${containerName}:/usr/local/etc/haproxy/haproxy.cfg`]);
  verifyCopiedConfig(runDocker, containerName, cfgText);
  runDocker(["start", containerName]);
  const verdict = await waitUntilRunning(runDocker, containerName);
  if (verdict) throw new ProxyConfigError(await describeFailedStart(runDocker, containerName, configDir, verdict, store.image ?? HAPROXY_IMAGE));
}

function installSignalTeardown(teardown, opts) {
  if (opts.noSignalHandlers || process.env.RPI_PROXY_NO_SIGNAL_TEARDOWN) return;
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      void teardown();
    });
  }
}

function proxyHandle({ store, runId, networkName, containerName, configDir, teardown }) {
  return {
    runId,
    network: networkName,
    container: containerName,
    configDir,
    ports: Object.fromEntries(Object.entries(store.providers).map(([name, entry]) => [name, entry.port])),
    baseUrlFor: (name) => {
      const entry = store.providers[name];
      if (!entry) throw new ProxyConfigError(`no proxy route for provider '${name}'`);
      return `http://${NETWORK_ALIAS}:${entry.port}/v1`;
    },
    teardown,
  };
}

export async function startProxyLifecycle(opts = {}) {
  const storeDir = resolveStoreDir(opts.storeDir);
  const runDocker = opts.docker ?? dockerCli;
  const { store, keys } = loadStoreWithKeys(storeDir);
  const { runId, networkName, containerName, started } = createRunIdentity();
  const { configDir, cfgPath, cfgText } = writeGeneratedConfig(store, keys);
  const teardown = makeTeardown(runDocker, { containerName, networkName, configDir });
  runDocker(["network", "create", "--label", `${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--label", `${PROXY_LABEL_START}=${started}`, networkName]);
  try {
    await startSidecar(runDocker, { storeDir, store, containerName, networkName, started, cfgPath, cfgText, configDir });
  } catch (e) {
    removeConfigDir(configDir);
    throw e;
  }
  installSignalTeardown(teardown, opts);
  return proxyHandle({ store, runId, networkName, containerName, configDir, teardown });
}

async function waitUntilRunning(runDocker, containerName, attempts = 6) {
  for (let i = 0; i < attempts; i++) {
    const state = dockerOut(runDocker, ["inspect", "-f", "{{.State.Running}}", containerName]).trim();
    if (state === "true") return;
    await sleep(500);
  }
  const state = dockerOut(runDocker, ["inspect", "-f", STATE_PROBE_FMT, containerName]).trim();
  const logs = dockerOut(runDocker, ["logs", containerName]);
  return { state, logs };
}

function tarOctalField(header, start, end) {
  return parseInt(header.toString("ascii", start, end).replace(/\0.*$/, "").trim() || "0", 8);
}

function tarHeaderFields(header) {
  return {
    size: parseInt(header.toString("ascii", 124, 136).replace(/\0.*$/, "").trim(), 8),
    type: header.toString("ascii", 156, 157),
    name: header.toString("utf8", 0, 100).replace(/\0.*$/, ""),
    mode: tarOctalField(header, 100, 108),
    uid: tarOctalField(header, 108, 116),
    gid: tarOctalField(header, 116, 124),
  };
}

function tarSizeIsUsable(size) {
  return Number.isFinite(size) && size >= 0;
}

function isTarFileTypeEntry(type) {
  return type === "0" || type === "\0";
}

function isTarConfigEntryName(name) {
  return name === "haproxy.cfg" || name.endsWith("/haproxy.cfg");
}

function isTarConfigEntry(type, name) {
  return isTarFileTypeEntry(type) && isTarConfigEntryName(name);
}

function tarEntrySha256(buf) {
  let off = 0;
  let result;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.toString("ascii", 257, 262) !== "ustar") return result;
    const fields = tarHeaderFields(header);
    if (!tarSizeIsUsable(fields.size)) return result;
    const dataEnd = off + 512 + fields.size;
    if (dataEnd > buf.length) return result;
    if (!result && isTarConfigEntry(fields.type, fields.name)) {
      result = {
        name: fields.name,
        bytes: fields.size,
        mode: fields.mode,
        uid: fields.uid,
        gid: fields.gid,
        sha: createHash("sha256").update(buf.subarray(off + 512, dataEnd)).digest("hex"),
      };
    }
    off = dataEnd + ((512 - (fields.size % 512)) % 512);
  }
  return result;
}

async function describeFailedStart(runDocker, containerName, configDir, verdict, imageRef) {
  const probe = (label, fn) => {
    try {
      return fn();
    } catch (e) {
      return `${label}: UNREADABLE (${String(e.message).split("\n")[0]})`;
    }
  };
  const cfgProof = probe("config inside container", () => {
    const tarText = runDocker(["cp", `${containerName}:/usr/local/etc/haproxy/haproxy.cfg`, "-"]);
    const entry = tarEntrySha256(Buffer.from(tarText, "latin1"));
    if (!entry) return "config inside container: tar stream unreadable";
    return `config inside container: ${entry.name} ${entry.bytes} bytes mode=${entry.mode ? entry.mode.toString(8) : "?"} uid=${entry.uid} gid=${entry.gid}`;
  });
  const argvProof = probe("container argv", () => dockerOut(runDocker, ["inspect", "-f", "entrypoint={{json .Config.Entrypoint}} cmd={{json .Config.Cmd}}", containerName]).trim());
  const imageUser = probe("image", () => dockerOut(runDocker, ["inspect", "-f", "image={{.RepoTags}} user='{{.Config.User}}' entrypoint={{json .Config.Entrypoint}}", imageRef]).trim());
  const events = probe("docker events", () => dockerOut(runDocker, ["events", "--filter", `container=${containerName}`, "--since", `${Math.floor(Date.now() / 1000) - 600}`, "--until", `${Math.floor(Date.now() / 1000)}`]));
  return `sidecar ${containerName} did not stay up (state: ${verdict.state || "unknown"}) — haproxy logs:\n${verdict.logs}\n${cfgProof}\n${argvProof}\n${imageUser}\ndocker events:\n${events}\ncontainer and network left in place for post-mortem — the age-gated reaper (node .sandcastle/proxylifecycle.mjs reap) collects them`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveMigrateInputs(opts) {
  const modelsPath = opts.modelsPath;
  const envPath = opts.envPath;
  const storeDir = resolveStoreDir(opts.storeDir);
  if (!modelsPath || !envPath) throw new ProxyConfigError("migrate needs --models and --env paths");
  const modelsDoc = JSON.parse(readFileSync(modelsPath, "utf8"));
  const envText = readFileSync(envPath, "utf8");
  return {
    modelsPath,
    envPath,
    storeDir,
    dryRun: !!opts.dryRun,
    modelsDoc,
    envText,
    envMap: parseEnvText(envText),
    storeFile: join(storeDir, "providers.json"),
  };
}

function migrateExistingStore({ storeDir, storeFile, modelsDoc, envMap }) {
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  chmodSync(storeFile, 0o600);
  chmodSync(join(storeDir, "provider-keys.env"), 0o600);
  for (const name of Object.keys(modelsDoc.providers ?? {})) {
    if (!store.providers[name]) {
      throw new ProxyConfigError(`provider '${name}' exists in models.json but not in the store — add it to ${storeFile} (upstream, port, apiKeyEnv, local) and re-run, or delete the store and re-derive`);
    }
  }
  const updatedKeys = [];
  for (const entry of Object.values(store.providers)) {
    if (!entry.apiKeyEnv) continue;
    const envValue = envMap[entry.apiKeyEnv];
    if (!envValue || envValue === keys[entry.apiKeyEnv]) continue;
    keys[entry.apiKeyEnv] = envValue;
    updatedKeys.push(entry.apiKeyEnv);
  }
  return { store, keys, updatedKeys, fresh: false };
}

function deriveMigratedStore({ modelsDoc, envMap, envPath, opts }) {
  const store = deriveStoreFromModels(modelsDoc, { image: opts.image, portBase: opts.portBase });
  const keys = {};
  for (const [name, entry] of Object.entries(store.providers)) {
    if (entry.apiKeyEnv && !envMap[entry.apiKeyEnv]) {
      throw new ProxyConfigError(`provider '${name}' needs ${entry.apiKeyEnv} in ${envPath} — paste the real key (unquoted) first, then re-run`);
    }
    if (entry.apiKeyEnv) keys[entry.apiKeyEnv] = envMap[entry.apiKeyEnv];
  }
  return { store, keys, updatedKeys: [], fresh: true };
}

function storeEnvKeyNames(store) {
  return Object.values(store.providers).map((entry) => entry.apiKeyEnv).filter(Boolean);
}

function scopedEnvLines(envText, envKeyNames) {
  return envText.split("\n").filter((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return true;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) return true;
    return !envKeyNames.includes(trimmed.slice(0, eq).trim());
  });
}

function migratePlan({ storeDir, dryRun, store, envMap, updatedKeys, fresh, proxiedModels, modelsDoc }) {
  const envKeyNames = storeEnvKeyNames(store);
  return {
    storeDir,
    fresh,
    dryRun,
    providers: Object.keys(store.providers),
    removedEnvKeys: envKeyNames.filter((k) => Boolean(envMap[k])),
    updatedKeys,
    modelsRewritten: JSON.stringify(proxiedModels) !== JSON.stringify(modelsDoc),
  };
}

function writeMigration({ storeDir, store, keys, updatedKeys, fresh, envPath, modelsPath, proxiedModels, envText, scopedLines }) {
  if (fresh) {
    writeStore(storeDir, store, keys);
  } else if (updatedKeys.length) {
    writeKeysFile(storeDir, keys);
  }
  if (scopedLines.join("\n") !== envText) {
    const envBackup = join(storeDir, ".env.pre-proxy.bak");
    writeFileSync(envBackup, envText, { mode: 0o600 });
    chmodSync(envBackup, 0o600);
  }
  writeFileSync(modelsPath, JSON.stringify(proxiedModels, null, 2) + "\n", { mode: statSync(modelsPath).mode & 0o777 });
  writeFileSync(envPath, scopedLines.join("\n"), { mode: statSync(envPath).mode & 0o777 });
}

export function migrate(opts = {}) {
  const ctx = resolveMigrateInputs(opts);
  const { store, keys, updatedKeys, fresh } = existsSync(ctx.storeFile)
    ? migrateExistingStore(ctx)
    : deriveMigratedStore({ ...ctx, opts });
  const proxiedModels = proxyModelsDoc(ctx.modelsDoc, store);
  const scopedLines = scopedEnvLines(ctx.envText, storeEnvKeyNames(store));
  const plan = migratePlan({ storeDir: ctx.storeDir, dryRun: ctx.dryRun, store, envMap: ctx.envMap, updatedKeys, fresh, proxiedModels, modelsDoc: ctx.modelsDoc });
  if (ctx.dryRun) return plan;
  writeMigration({ storeDir: ctx.storeDir, store, keys, updatedKeys, fresh, envPath: ctx.envPath, modelsPath: ctx.modelsPath, proxiedModels, envText: ctx.envText, scopedLines });
  return plan;
}
function proxyShapeHost(baseUrl) {
  try {
    return new URL(baseUrl ?? "").hostname;
  } catch {
    return "";
  }
}

function resolveBootstrapInputs(opts) {
  const modelsPath = opts.modelsPath;
  const storeDir = resolveStoreDir(opts.storeDir);
  if (!modelsPath) throw new ProxyConfigError("bootstrap needs --models <path> (it derives the provider set from a pre-proxy models.json)");
  const modelsDoc = JSON.parse(readFileSync(modelsPath, "utf8"));
  const providers = modelsDoc?.providers;
  if (!providers || typeof providers !== "object" || Array.isArray(providers)) {
    throw new ProxyConfigError(`${modelsPath} has no providers object — bootstrap derives the store from it; run bin/init-repo.sh once so models.json exists, then re-run`);
  }
  return {
    modelsPath,
    storeDir,
    rederive: !!opts.rederive,
    printOnly: !!opts.printRequiredKeys,
    modelsDoc,
    providers,
    storeFile: join(storeDir, "providers.json"),
  };
}

function refuseExistingStore({ storeFile, modelsPath, providers, rederive }) {
  if (!existsSync(storeFile) || rederive) return;
  const proxyShaped = Object.values(providers).some((p) => proxyShapeHost(p?.baseUrl) === NETWORK_ALIAS);
  if (proxyShaped) {
    throw new ProxyConfigError(`the store at ${storeFile} is already live and ${modelsPath} already points at ${NETWORK_ALIAS} — nothing to bootstrap; launch with bin/tui.sh (--rederive is only for re-deriving from a pre-proxy ${modelsPath})`);
  }
  throw new ProxyConfigError(`store already exists at ${storeFile} — bootstrap never clobbers an existing store (custody, not stale state). To extend or re-verify it run bin/migrate-proxy-stage1.sh; to re-derive it deliberately re-run with --rederive from a pre-proxy ${modelsPath}`);
}

function refuseProxyShapedProviders({ modelsPath, providers }) {
  for (const [name, p] of Object.entries(providers)) {
    if (proxyShapeHost(p?.baseUrl) !== NETWORK_ALIAS) continue;
    throw new ProxyConfigError(`${modelsPath} is already proxy-shaped (provider '${name}' baseUrl points at ${NETWORK_ALIAS}) — the real upstreams are unrecoverable from the repo once stage 1 has run. Copy the pre-migration provider baseUrls back from your host pi config (~/.pi/agent/models.json — a re-provision re-copies it while no store is live) or re-paste the upstreams into ${modelsPath}, then re-run; bootstrap never guesses an upstream`);
  }
}

function collectBootstrapKeys(required) {
  const supplied = process.stdin.isTTY ? {} : parseEnvText(readFileSync(0, "utf8"));
  const missing = required.filter((k) => !supplied[k]);
  if (missing.length) {
    throw new ProxyConfigError(`bootstrap needs a non-empty value for ${missing.join(", ")} on fd 0 (NAME=value lines) — bin/bootstrap-store.sh prompts for them with hidden input; key values never ride argv and never touch a temp file`);
  }
  const keys = {};
  for (const k of required) keys[k] = supplied[k];
  const unexpected = Object.keys(supplied).filter((k) => !Object.hasOwn(keys, k));
  if (unexpected.length) {
    throw new ProxyConfigError(`stdin carried name(s) the derived store does not require: ${unexpected.join(", ")} — expected exactly ${required.join(", ") || "(every provider is keyless)"}. Forward names (GH_TOKEN and friends) go to forwards.env, never here`);
  }
  return keys;
}

export function bootstrap(opts = {}) {
  const ctx = resolveBootstrapInputs(opts);
  refuseExistingStore(ctx);
  refuseProxyShapedProviders(ctx);
  const store = deriveStoreFromModels(ctx.modelsDoc, { image: opts.image, portBase: opts.portBase });
  const required = storeEnvKeyNames(store);
  if (ctx.printOnly) {
    process.stdout.write(required.join("\n") + (required.length ? "\n" : ""));
    return { storeDir: ctx.storeDir, printOnly: ctx.printOnly, providers: Object.keys(store.providers), requiredKeys: required };
  }
  const keys = collectBootstrapKeys(required);
  writeStore(ctx.storeDir, store, keys);
  const proxiedModels = proxyModelsDoc(ctx.modelsDoc, store);
  writeFileSync(ctx.modelsPath, JSON.stringify(proxiedModels, null, 2) + "\n", { mode: statSync(ctx.modelsPath).mode & 0o777 });
  return { storeDir: ctx.storeDir, providers: Object.keys(store.providers), requiredKeys: required, rederived: ctx.rederive, modelsRewritten: true };
}

function probeProvider(runDocker, network, image, provider, entry) {
  const url = `http://${NETWORK_ALIAS}:${entry.port}/v1/models`;
  const out = String(runDocker(["run", "--rm", "--network", network, image ?? HAPROXY_IMAGE, "sh", "-c", `wget -T 5 -O - -S ${url} 2>&1 || true`]));
  const codeMatch = /HTTP\/1\.[01] (\d{3})/.exec(out);
  const code = codeMatch ? Number(codeMatch[1]) : undefined;
  return { provider, port: entry.port, url, code, output: out, ok: code !== undefined && code >= 200 && code < 300 };
}

function smokeProbes(runDocker, life, store) {
  return Object.entries(store.providers).map(([provider, entry]) =>
    probeProvider(runDocker, life.network, store.image, provider, entry));
}

export async function proxySmoke(opts = {}) {
  const storeDir = resolveStoreDir(opts.storeDir);
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  const envFile = opts.envFile ?? join(storeDir, "provider-keys.env");
  const validateFn = opts.validateFn ?? ((s, k) => haproxyValidate(haproxyConfig(s, k), { envFile }));
  const cert = validateFn(store, keys);
  const runDocker = opts.docker ?? dockerCli;
  const life = await startProxyLifecycle({ storeDir, docker: opts.docker, noSignalHandlers: opts.noSignalHandlers });
  try {
    const probes = smokeProbes(runDocker, life, store);
    const ok = probes.every((p) => p.ok);
    const degraded = probes.some((p) => p.code !== undefined && p.code >= 500);
    let sidecarState;
    let sidecarLogs;
    if (!ok) {
      sidecarState = dockerOut(runDocker, ["inspect", "-f", STATE_PROBE_FMT, life.container]).trim();
      sidecarLogs = dockerOut(runDocker, ["logs", life.container]);
    }
    return { ok, degraded, probes, sidecarState, sidecarLogs, cert };
  } finally {
    if (!opts.keep) await life.teardown();
  }
}

function cliFlagReader(rest) {
  return (name) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
}

function cliMigrate(rest, flag) {
  const plan = migrate({
    modelsPath: flag("models"),
    envPath: flag("env"),
    storeDir: flag("store-dir"),
    dryRun: rest.includes("--dry-run"),
    image: flag("image"),
  });
  process.stdout.write(`migrate${plan.dryRun ? " (dry-run, nothing written)" : ""}: store ${plan.fresh ? "created" : plan.updatedKeys.length ? "extended" : "verified"} at ${plan.storeDir}; providers [${plan.providers.join(", ")}]; env keys removed [${plan.removedEnvKeys.join(", ") || "none"}]${plan.updatedKeys.length ? `; store keys updated from the env file [${plan.updatedKeys.join(", ")}]` : ""}; models.json ${plan.modelsRewritten ? "rewritten to proxy mode" : "already proxy mode"}\n`);
  return 0;
}

function cliBootstrap(rest, flag) {
  const plan = bootstrap({
    modelsPath: flag("models"),
    storeDir: flag("store-dir"),
    rederive: rest.includes("--rederive"),
    printRequiredKeys: rest.includes("--print-required-keys"),
    image: flag("image"),
  });
  if (plan.printOnly) {
    process.stderr.write(`bootstrap pre-check OK: providers [${plan.providers.join(", ")}]; keys needed [${plan.requiredKeys.join(", ") || "none — every provider is keyless"}]\n`);
  } else {
    process.stdout.write(`bootstrap${plan.rederived ? " (--rederive)" : ""}: store created at ${plan.storeDir}; providers [${plan.providers.join(", ")}]; keys written [${plan.requiredKeys.join(", ") || "none"}]; models.json rewritten to proxy mode; next step bin/tui.sh\n`);
  }
  return 0;
}

function cliCheck(rest, flag) {
  const store = loadStore(flag("store-dir"));
  loadKeys(flag("store-dir"));
  process.stdout.write(`check OK: ${Object.keys(store.providers).length} provider(s) [${Object.keys(store.providers).join(", ")}]\n`);
  return 0;
}

function cliPrintConfig(rest, flag) {
  const store = loadStore(flag("store-dir"));
  const keys = loadKeys(flag("store-dir"));
  process.stdout.write(haproxyConfig(store, keys));
  return 0;
}

function cliValidateInputs(flag) {
  const modelsPath = flag("models");
  if (modelsPath) {
    if (!flag("env")) throw new ProxyConfigError("derive-mode validate needs --env alongside --models (the candidate config injects keys from the env text)");
    return {
      store: deriveStoreFromModels(JSON.parse(readFileSync(modelsPath, "utf8")), { image: flag("image") }),
      keys: parseEnvText(readFileSync(flag("env"), "utf8")),
      modelsPath,
    };
  }
  return {
    store: loadStore(flag("store-dir")),
    keys: loadKeys(flag("store-dir")),
    modelsPath,
  };
}

function cliValidate(rest, flag) {
  const { store, keys, modelsPath } = cliValidateInputs(flag);
  const res = haproxyValidate(haproxyConfig(store, keys), { envFile: flag("env-file") ?? (modelsPath ? undefined : join(resolveStoreDir(flag("store-dir")), "provider-keys.env")) });
  process.stdout.write(`validate OK via ${res.tool} (HAProxy ${res.version}${flag("env-file") || !modelsPath ? ", env-file expansion exercised" : ""}): ${Object.keys(store.providers).length} listener(s) parse clean\n`);
  return 0;
}

function cliSmokeProbeLine(p) {
  const verdict = p.ok ? "PASS" : p.code !== undefined && p.code >= 500 ? "DEGRADED" : "FAIL";
  const status = p.code !== undefined ? ` (HTTP ${p.code})` : " (no HTTP status — unreachable or unparseable)";
  return `probe ${p.url} (${p.provider}) → ${verdict}${status}`;
}

function cliSmokeFailureBanner(r) {
  return r.degraded
    ? "a 5xx came back — a listener is up but its upstream path is broken; do NOT proceed to the TUI\n"
    : "at least one listener did not answer 2xx on /v1/models — do NOT proceed to the TUI\n";
}

export async function cliSmoke(rest, flag, smokeFn = proxySmoke) {
  const r = await smokeFn({ storeDir: flag("store-dir"), keep: rest.includes("--keep") });
  process.stdout.write(`smoke: config certified via ${r.cert.tool} (HAProxy ${r.cert.version}, env-file expansion exercised)\n`);
  for (const p of r.probes) {
    process.stdout.write(`${cliSmokeProbeLine(p)}\n`);
  }
  if (r.ok) return 0;
  for (const p of r.probes) {
    if (!p.ok) process.stdout.write(`${p.url} output:\n${p.output.trim() || "(no probe output)"}\n`);
  }
  process.stdout.write(cliSmokeFailureBanner(r));
  process.stdout.write(`sidecar state: ${r.sidecarState || "unknown"}\nsidecar logs:\n${r.sidecarLogs || "(empty)"}\n`);
  return 1;
}

function cliCheckForwards(rest, flag) {
  const forwards = checkForwards({ storeDir: flag("store-dir") });
  process.stdout.write(`forwards OK (${join(resolveStoreDir(flag("store-dir")), "forwards.env")}): ${Object.keys(forwards).join(", ")}\n`);
  return 0;
}

function cliReap() {
  const removed = reapOrphans({});
  process.stdout.write(`reap: removed ${removed.containers.length} container(s), ${removed.networks.length} network(s)\n`);
  return 0;
}

const CLI_RUNNERS = {
  migrate: cliMigrate,
  bootstrap: cliBootstrap,
  check: cliCheck,
  "print-config": cliPrintConfig,
  validate: cliValidate,
  smoke: cliSmoke,
  "check-forwards": cliCheckForwards,
  reap: cliReap,
};

async function cli(argv) {
  const [cmd, ...rest] = argv;
  if (!Object.hasOwn(CLI_RUNNERS, cmd)) {
    process.stderr.write("usage: proxylifecycle.mjs <migrate|bootstrap|check|check-forwards|validate|print-config|smoke|reap> [--models PATH --env PATH | --store-dir DIR] [--dry-run]\n");
    return 2;
  }
  return CLI_RUNNERS[cmd](rest, cliFlagReader(rest));
}

if (process.argv[1] && (process.argv[1].endsWith("proxylifecycle.mjs") || process.argv[1].endsWith("proxylifecycle"))) {
  cli(process.argv.slice(2))
    .then((rc) => {
      if (rc !== 0) process.exitCode = rc;
    })
    .catch((e) => {
      process.stderr.write(`${e.message}\n`);
      process.exitCode = 1;
    });
}
