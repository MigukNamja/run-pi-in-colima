import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { GH_RW_ENV_FILE, GH_RW_TOKEN_NAME, ProxyConfigError, parseEnvText, resolveStoreDir } from "./proxylifecycle-shared.mjs";

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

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

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function refuseProviderResolveTo(file, name, entry) {
  if (entry.resolveTo === undefined || entry.resolveTo === null) return;
  if (typeof entry.resolveTo !== "string" || !IPV4_RE.test(entry.resolveTo)) {
    throw new ProxyConfigError(`${file}: provider '${name}' resolveTo must be an IPv4 address or null (got ${JSON.stringify(entry.resolveTo)}) — it pins the upstream hostname to that address inside the sidecar (docker --add-host)`);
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
  refuseProviderResolveTo(file, name, entry);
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
  if (GH_RW_TOKEN_NAME in keys) {
    throw new ProxyConfigError(`${file} carries ${GH_RW_TOKEN_NAME} — the read-write GitHub token belongs only in ${join(storeDir, GH_RW_ENV_FILE)}, which the AFK sidecar's --env-file never loads; move the line there`);
  }
  return keys;
}

export function writeStore(storeDir, store, keys) {
  mkdirSync(storeDir, { recursive: true });
  chmodSync(storeDir, 0o700);
  const storeFile = join(storeDir, "providers.json");
  writeFileSync(storeFile, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
  chmodSync(storeFile, 0o600);
  writeKeysFile(storeDir, keys);
}

export function writeKeysFile(storeDir, keys) {
  const keysFile = join(storeDir, "provider-keys.env");
  const keyLines = Object.entries(keys).map(([k, v]) => `${k}=${v}`);
  writeFileSync(keysFile, keyLines.join("\n") + "\n", { mode: 0o600 });
  chmodSync(keysFile, 0o600);
}

export function loadStoreWithKeys(storeDir) {
  const store = loadStore(storeDir);
  const keys = loadKeys(storeDir);
  for (const [name, entry] of Object.entries(store.providers)) {
    if (entry.apiKeyEnv && !keys[entry.apiKeyEnv]) {
      throw new ProxyConfigError(`provider '${name}' needs ${entry.apiKeyEnv} in ${join(storeDir, "provider-keys.env")} — re-run bin/migrate-proxy-stage1.sh`);
    }
  }
  return { store, keys };
}

export function storeEnvKeyNames(store) {
  return Object.values(store.providers).map((entry) => entry.apiKeyEnv).filter(Boolean);
}

export function resolveToHostFlags(store) {
  return Object.values(store.providers).filter((e) => e.resolveTo).flatMap((e) => ["--add-host", `${new URL(e.upstream).hostname}:${e.resolveTo}`]);
}
