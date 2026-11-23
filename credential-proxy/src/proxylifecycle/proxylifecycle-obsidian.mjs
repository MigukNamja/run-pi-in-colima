import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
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
  const file = join(storeDir, OBSIDIAN_ENV_FILE);
  if (!existsSync(file)) return null;
  const mode = statSync(file).mode & 0o777;
  if (mode !== 0o600) throw new ProxyConfigError(`${file} is not 0600 (got ${mode.toString(8)}) — chmod 600 ${file}, then re-run`);
  const keys = parseEnvText(readFileSync(file, "utf8"));
  const names = Object.keys(keys);
  if (names.length !== 1 || names[0] !== OBSIDIAN_KEY_NAME || !keys[OBSIDIAN_KEY_NAME].trim()) {
    throw new ProxyConfigError(`${file} must hold exactly one non-empty ${OBSIDIAN_KEY_NAME} line (found: ${names.join(", ") || "nothing"})`);
  }
  return keys;
}

export function obsidianConfig(keys, upstream = {}) {
  if (!String(keys?.[OBSIDIAN_KEY_NAME] ?? "").trim()) throw new ProxyConfigError(`the Obsidian route needs a non-empty ${OBSIDIAN_KEY_NAME} in its key file`);
  const { host, port } = { ...OBSIDIAN_UPSTREAM, ...upstream };
  return [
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
}

export function obsidianClientEnv() {
  return { OBSIDIAN_API_URL: `http://${OBSIDIAN_ALIAS}:${OBSIDIAN_PORT}` };
}

export function assertObsidianMembership(runDocker, container, expected) {
  const out = dockerOut(runDocker, ["inspect", "-f", "{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}", container]);
  const got = String(out).split(/\s+/).filter(Boolean).sort();
  const want = [...expected].sort();
  if (got.join(" ") !== want.join(" ")) {
    throw new ProxyConfigError(`the Obsidian sidecar ${container} is on networks [${got.join(", ")}], expected exactly [${want.join(", ")}] — its per-run network membership is the line between the interactive session and the AFK sandbox`);
  }
}

export function assertNoObsidianRoute(runDocker, network) {
  const out = String(dockerOut(runDocker, ["ps", "-a", "--filter", `network=${network}`, "--filter", `label=${OBSIDIAN_LABEL}`, "--format", "{{.Names}}"])).trim();
  if (out) throw new ProxyConfigError(`network ${network} has a route to the Obsidian sidecar (${out.split("\n").join(", ")}) — only the interactive session's run network may`);
}

export async function startObsidianSidecar(runDocker, { storeDir, keys, network, runId, started, internal, image }) {
  const name = `${OBSIDIAN_NAME_PREFIX}${runId}`;
  const configDir = mkdtempSync(join(tmpdir(), "rpi-obsidian-"));
  chmodSync(configDir, 0o700);
  const teardown = async () => {
    try {
      runDocker(["rm", "-f", name]);
    } catch (e) {
      process.stderr.write(`credproxy: Obsidian sidecar removal failed (${e.message}) — the reaper collects it\n`);
    }
    rmSync(configDir, { recursive: true, force: true });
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
    return { container: name, env: obsidianClientEnv(), teardown };
  } catch (e) {
    await teardown();
    throw e;
  }
}
