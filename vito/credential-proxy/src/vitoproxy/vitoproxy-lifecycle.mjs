import { NETWORK_ALIAS, PROXY_LABEL, PROXY_LABEL_START, PROXY_PORT, VitoProxyError } from "./vitoproxy-shared.mjs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { npmClientEnv } from "./vitoproxy-npm.mjs";
import { removeContainers, removeNetwork } from "./vitoproxy-teardown.mjs";
import { EMBED_PATH, EMBED_PORT, parseEmbedTarget } from "./vitoproxy-embed.mjs";
import { SYSTEMONE_PATH, SYSTEMONE_PORT, parseSystemOneTarget } from "./vitoproxy-systemone.mjs";
import { renderHandoff } from "./vitoproxy-handoff.mjs";

export const HANDOFF_DIR = "/run/vitoproxy";
export const HANDOFF_FILE = `${HANDOFF_DIR}/handoff.json`;
export const LOG_DIR = "/var/log/vitoproxy";
export const CA_DIR = "/ca";
export const REAP_MIN_AGE_MS = 15 * 60_000;

export const names = (runId) => ({ network: `vito-net-${runId}`, container: `vito-proxy-${runId}` });

function labels(now) {
  return ["--label", `${PROXY_LABEL}=1`, "--label", `${PROXY_LABEL_START}=${Math.floor(now / 1000)}`];
}

function runArgs({ runId, image, command, caDir, logDir, now, npm, addHosts, embed, systemOne }) {
  const { container } = names(runId);
  return [
    "run", "-d", "--name", container, ...labels(now),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", `${HANDOFF_DIR}:mode=0700,size=1m`,
    "--tmpfs", "/tmp:mode=1777,size=16m",
    ...addHosts.flatMap((h) => ["--add-host", h]),
    ...(npm ? ["-e", "VITO_NPM_ROUTE=1"] : []),
    ...(embed ? ["-e", `VITO_EMBED_ROUTE=${embed}`] : []),
    ...(systemOne ? ["-e", `VITO_SYSTEMONE_ROUTE=${systemOne}`] : []),
    "-v", `${caDir}:${CA_DIR}:ro`,
    "-v", `${logDir}:${LOG_DIR}`,
    image, ...command,
  ];
}

const LOOPBACK = "127.0.0.1,localhost,::1";

function assertRouteTarget(name, spec, parse) {
  if (spec && !parse(spec)) throw new VitoProxyError(`${name} route target '${spec}' is not host:port`);
}

export function sandboxEnv() {
  const url = `http://${NETWORK_ALIAS}:${PROXY_PORT}`;
  const ca = `${CA_DIR}/ca.crt`;
  return {
    HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url,
    NODE_USE_ENV_PROXY: "1", NODE_OPTIONS: "--disable-warning=UNDICI-EHPA", NO_PROXY: LOOPBACK, no_proxy: LOOPBACK,
    NODE_EXTRA_CA_CERTS: ca, SSL_CERT_FILE: ca, CURL_CA_BUNDLE: ca, GIT_SSL_CAINFO: ca, REQUESTS_CA_BUNDLE: ca,
    npm_config_cafile: ca, NPM_CONFIG_CAFILE: ca,
    CEZ_ENV_PASSTHROUGH: "SSL_CERT_FILE,CURL_CA_BUNDLE,GIT_SSL_CAINFO,REQUESTS_CA_BUNDLE",
  };
}

export function sandboxNetwork(runId) {
  return names(runId).network;
}

function assertLogDirShared({ docker, container, runId, logDir }) {
  const name = `.vito-sentinel-${runId}`;
  const host = join(logDir, name);
  mkdirSync(logDir, { recursive: true });
  writeFileSync(host, "");
  try {
    docker(["exec", container, "test", "-f", `${LOG_DIR}/${name}`]);
  } catch {
    throw new VitoProxyError(`proxy log directory ${logDir} is not visible inside the proxy container; share it into the Colima VM (check the Colima mounts) or choose a logDir under a shared path`);
  } finally {
    rmSync(host, { force: true });
  }
}

export function startProxy({ docker, runId, image, command, caDir, logDir, grants, npm = false, addHosts = [], embed = null, systemOne = null, now = Date.now() }) {
  assertRouteTarget("embed", embed, parseEmbedTarget);
  assertRouteTarget("systemone", systemOne, parseSystemOneTarget);
  if (!Array.isArray(command) || command.length === 0) throw new VitoProxyError("no proxy command — pass the argv the container runs, for example node /app/server.mjs");
  if (grants.length === 0) throw new VitoProxyError("no granted secrets — pass the grants resolved for this run, since a proxy with none injects nothing");
  const { network, container } = names(runId);
  try {
    docker(["network", "create", "--internal", ...labels(now), network]);
    docker(runArgs({ runId, image, command, caDir, logDir, now, npm, addHosts, embed, systemOne }));
    docker(["network", "connect", "--alias", NETWORK_ALIAS, network, container]);
    assertLogDirShared({ docker, container, runId, logDir });
    const write = `umask 077 && cat > ${HANDOFF_FILE}.tmp && mv ${HANDOFF_FILE}.tmp ${HANDOFF_FILE}`;
    docker(["exec", "-i", container, "sh", "-c", write], { input: renderHandoff(grants) });
  } catch (e) {
    stopProxy({ docker, runId });
    throw e;
  }
  return { network, container, npmRoute: npm ? { env: npmClientEnv(`${CA_DIR}/ca.crt`) } : null, embedRoute: embed ? { forward: `${NETWORK_ALIAS}:${EMBED_PORT}`, path: EMBED_PATH } : null, systemOneRoute: systemOne ? { forward: `${NETWORK_ALIAS}:${SYSTEMONE_PORT}`, path: SYSTEMONE_PATH } : null };
}

export function stopProxy({ docker, runId, sleep, log }) {
  const { network, container } = names(runId);
  removeContainers({ docker, names: [container], sleep });
  removeNetwork({ docker, network, sleep, log });
}

export function withProxy(options, fn) {
  const handle = startProxy(options);
  const done = () => stopProxy(options);
  let result;
  try {
    result = fn(handle);
  } catch (e) {
    done();
    throw e;
  }
  if (result && typeof result.then === "function") return result.finally(done);
  done();
  return result;
}

function safe(docker, args) {
  try {
    return docker(args);
  } catch {
    return "";
  }
}

function aged(docker, inspect, labelPath, id, now, minAgeMs) {
  const out = safe(docker, [...inspect, id, "--format", `{{index ${labelPath} "${PROXY_LABEL_START}"}}`]).trim();
  const started = Number(out);
  return out !== "" && Number.isFinite(started) && now / 1000 - started >= minAgeMs / 1000;
}

export function reapStale({ docker, now = Date.now(), minAgeMs = REAP_MIN_AGE_MS }) {
  const removed = [];
  const ps = safe(docker, ["ps", "-a", "--filter", `label=${PROXY_LABEL}=1`, "--format", "{{.ID}}|{{.State}}"]);
  for (const line of ps.split("\n").filter(Boolean)) {
    const [id, state] = line.split("|");
    if (state !== "running" && aged(docker, ["inspect"], ".Config.Labels", id, now, minAgeMs)) {
      safe(docker, ["rm", "-f", id]);
      removed.push(id);
    }
  }
  const nets = safe(docker, ["network", "ls", "--filter", `label=${PROXY_LABEL}=1`, "--format", "{{.Name}}"]);
  for (const name of nets.split("\n").filter(Boolean)) {
    if (!aged(docker, ["network", "inspect"], ".Labels", name, now, minAgeMs)) continue;
    safe(docker, ["network", "rm", name]);
    removed.push(name);
  }
  return removed;
}
