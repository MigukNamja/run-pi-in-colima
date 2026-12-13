import assert from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, openSync, fstatSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HAPROXY_IMAGE,
  OBSIDIAN_ALIAS,
  OBSIDIAN_ENV_FILE,
  OBSIDIAN_KEY_NAME,
  PROXY_LABEL,
  PROXY_LABEL_STAGE,
  PROXY_LABEL_START,
  ProxyConfigError,
  parseEnvText,
} from "./proxylifecycle-shared.mjs";
import { dockerOut, waitUntilRunning } from "./proxylifecycle-docker.mjs";
import { CONFIG_HEADER_LINES } from "./proxylifecycle-config.mjs";
import { describeFailedStart, verifyCopiedConfig } from "./proxylifecycle-postmortem.mjs";

export const OBSIDIAN_LABEL = "runpi.obsidian";
export const OBSIDIAN_NAME_PREFIX = "rpi-obsidian-";
export const OBSIDIAN_PORT = 27123;
export const OBSIDIAN_UPSTREAM = { host: "host.docker.internal", port: 27124 };

export function loadObsidianKeys(storeDir) {
  assert(typeof storeDir === "string" && storeDir.length > 0, `the Obsidian keys are looked up in a real store dir (got ${JSON.stringify(storeDir)})`);
  const file = join(storeDir, OBSIDIAN_ENV_FILE);
  let fd;
  try {
    fd = openSync(file, "r");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  try {
    const mode = fstatSync(fd).mode & 0o777;
    if (mode !== 0o600) throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
    const keys = parseEnvText(readFileSync(fd, "utf8"));
    const names = Object.keys(keys);
    if (names.length !== 1 || names[0] !== OBSIDIAN_KEY_NAME || !keys[OBSIDIAN_KEY_NAME].trim()) {
      throw new ProxyConfigError(`${file} must hold exactly one non-empty ${OBSIDIAN_KEY_NAME} line (found: ${names.join(", ") || "nothing"})`);
    }
    assert(
      Object.keys(keys).length === 1 && keys[OBSIDIAN_KEY_NAME].trim().length > 0,
      `a surviving Obsidian key file holds exactly one non-empty ${OBSIDIAN_KEY_NAME} (${file} names ${JSON.stringify(names)} with ${JSON.stringify(keys[OBSIDIAN_KEY_NAME]?.trim().length ?? 0)} non-empty characters)`,
    );
    return keys;
  } finally {
    closeSync(fd);
  }
}

export function obsidianConfig(keys, upstream = {}) {
  assert(keys && typeof keys === "object", `the Obsidian config is built from a key map (got ${JSON.stringify(keys)})`);
  if (!String(keys?.[OBSIDIAN_KEY_NAME] ?? "").trim()) throw new ProxyConfigError(`the Obsidian route needs a non-empty ${OBSIDIAN_KEY_NAME} in its key file`);
  const { host, port } = { ...OBSIDIAN_UPSTREAM, ...upstream };
  const config = [
    ...CONFIG_HEADER_LINES,
    "",
    "frontend obsidian",
    `  bind *:${OBSIDIAN_PORT}`,
    "  http-request normalize-uri fragment-strip",
    "  http-request normalize-uri percent-decode-unreserved strict",
    "  http-request normalize-uri path-merge-slashes",
    "  http-request normalize-uri path-strip-dot",
    "  http-request normalize-uri path-strip-dotdot full",
    "  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }",
    "  acl is_root path /",
    "  acl is_vault path_beg /vault/",
    "  acl is_vault_file path_reg ^/vault/.+[^/]$",
    "  acl is_search path /search/simple/",
    "  http-request del-header Authorization",
    "  http-request del-header X-Forwarded- -m beg",
    "  http-request del-header Forwarded",
    `  http-request set-header Host ${host}:${port}`,
    `  http-request set-header Authorization "Bearer \${${OBSIDIAN_KEY_NAME}}"`,
    "  http-request allow if METH_GET is_root",
    "  http-request allow if METH_GET is_vault",
    "  http-request allow if METH_PUT is_vault_file",
    "  http-request allow if METH_POST is_search",
    "  http-request deny deny_status 403",
    "  default_backend obsidian_upstream",
    "",
    "backend obsidian_upstream",
    `  server upstream ${host}:${port} ssl verify none sni str(${host})`,
    "",
  ].join("\n");
  assert(config.includes(`server upstream ${host}:${port}`), `the Obsidian backend dials the merged upstream host and port (upstream ${host}:${port} is missing from the rendered config)`);
  assert(config.includes("del-header Authorization"), `the Obsidian config strips caller credentials before forwarding (the rendered config strips headers ${JSON.stringify(config.split("\n").filter((l) => l.includes("del-header")).map((l) => l.trim()))})`);
  return config;
}

export function obsidianClientEnv() {
  const env = { OBSIDIAN_API_URL: `http://${OBSIDIAN_ALIAS}:${OBSIDIAN_PORT}` };
  const url = new URL(env.OBSIDIAN_API_URL);
  assert(url.hostname === OBSIDIAN_ALIAS, `the Obsidian client URL points at the sidecar's ${OBSIDIAN_ALIAS} alias (built ${JSON.stringify(env.OBSIDIAN_API_URL)} read hostname ${JSON.stringify(url.hostname)})`);
  assert(url.port === String(OBSIDIAN_PORT), `the Obsidian client URL points at the sidecar's port (built ${JSON.stringify(env.OBSIDIAN_API_URL)} read port ${JSON.stringify(url.port)} against ${String(OBSIDIAN_PORT)})`);
  return env;
}

export function assertObsidianMembership(runDocker, container, expected) {
  assert(typeof runDocker === "function", `the membership check asks ${typeof runDocker} to inspect a container, when it needs a docker runner`);
  assert(typeof container === "string" && container.length > 0, `the membership check needs a sidecar container name (got ${JSON.stringify(container)})`);
  const out = dockerOut(runDocker, ["inspect", "-f", "{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}", container]);
  const got = String(out).split(/\s+/).filter(Boolean).sort();
  const want = [...expected].sort();
  if (got.join(" ") !== want.join(" ")) {
    throw new ProxyConfigError(`the Obsidian sidecar ${container} is on networks [${got.join(", ")}], expected exactly [${want.join(", ")}] — its per-run network membership is the line between the interactive session and the AFK sandbox`);
  }
  assert(got.length === want.length && got.every((n, i) => n === want[i]), `the sidecar ${container} network membership is exactly the expected set (inspected ${JSON.stringify(got)} against expected ${JSON.stringify(want)})`);
}

export function assertNoObsidianRoute(runDocker, network) {
  assert(typeof runDocker === "function", `the route check asks ${typeof runDocker} to list a network's containers, when it needs a docker runner`);
  assert(typeof network === "string" && network.length > 0, `the route check needs a named network (got ${JSON.stringify(network)})`);
  const out = String(dockerOut(runDocker, ["ps", "-a", "--filter", `network=${network}`, "--filter", `label=${OBSIDIAN_LABEL}`, "--format", "{{.Names}}"])).trim();
  if (out) throw new ProxyConfigError(`network ${network} has a route to the Obsidian sidecar (${out.split("\n").join(", ")}) — only the interactive session's run network may`);
  assert(out === "", "no Obsidian-labeled container shares the checked network");
}

export async function startObsidianSidecar(runDocker, { storeDir, keys, network, runId, started, internal, image }) {
  assert(typeof runDocker === "function", `the sidecar asks ${typeof runDocker} to create and start it, when it needs a docker runner`);
  assert(typeof network === "string" && network.length > 0, `the sidecar starts on a named network (got ${JSON.stringify(network)})`);
  const name = `${OBSIDIAN_NAME_PREFIX}${runId}`;
  const configDir = mkdtempSync(join(tmpdir(), "rpi-obsidian-"));
  chmodSync(configDir, 0o700);
  const teardown = async () => {
    assert(existsSync(configDir), `the sidecar teardown finds the temp config dir it must remove (${JSON.stringify(configDir)} is missing)`);
    try {
      runDocker(["rm", "-f", name]);
    } catch (e) {
      process.stderr.write(`credproxy: Obsidian sidecar removal failed (${e.message}) — the reaper collects it\n`);
    }
    rmSync(configDir, { recursive: true, force: true });
    assert(!existsSync(configDir), `the sidecar teardown removes its temp config dir (${JSON.stringify(configDir)} still exists)`);
  };
  try {
    const cfgText = obsidianConfig(keys);
    const cfgPath = join(configDir, "haproxy.cfg");
    writeFileSync(cfgPath, cfgText, { mode: 0o644 });
    runDocker(["create", "--name", name, "--network", network, "--network-alias", OBSIDIAN_ALIAS,
      "--add-host", `${OBSIDIAN_UPSTREAM.host}:host-gateway`,
      "--label", `${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--label", `${PROXY_LABEL_START}=${started}`, "--label", `${OBSIDIAN_LABEL}=1`,
      "--env-file", join(storeDir, OBSIDIAN_ENV_FILE), "--entrypoint", "haproxy", image ?? HAPROXY_IMAGE,
      "-f", "/usr/local/etc/haproxy/haproxy.cfg", "-db"]);
    runDocker(["cp", cfgPath, `${name}:/usr/local/etc/haproxy/haproxy.cfg`]);
    verifyCopiedConfig(runDocker, name, cfgText);
    if (internal) runDocker(["network", "connect", "bridge", name]);
    runDocker(["start", name]);
    const verdict = await waitUntilRunning(runDocker, name);
    if (verdict) throw new ProxyConfigError(await describeFailedStart(runDocker, name, configDir, verdict, image ?? HAPROXY_IMAGE));
    assertObsidianMembership(runDocker, name, internal ? [network, "bridge"] : [network]);
    const result = { container: name, env: obsidianClientEnv(), teardown };
    assert(result.container.endsWith(runId), `the started sidecar container carries its run id (container ${JSON.stringify(result.container)} read against run ${JSON.stringify(runId)})`);
    return result;
  } catch (e) {
    await teardown();
    throw e;
  }
}
