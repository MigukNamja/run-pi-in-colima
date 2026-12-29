import assert from "node:assert/strict";
import { NETWORK_ALIAS, PROXY_LABEL, PROXY_LABEL_START, PROXY_PORT, VitoProxyError } from "./vitoproxy-shared.mjs";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vitoproxyNpmClientEnv } from "./vitoproxy-npm.mjs";
import { removeContainers, removeNetwork, stderrLog } from "./vitoproxy-teardown.mjs";
import { EMBED_PATH, EMBED_PORT, parseEmbedTarget } from "./vitoproxy-embed.mjs";
import { SYSTEMONE_PATH, SYSTEMONE_PORT, parseSystemOneTarget } from "./vitoproxy-systemone.mjs";
import { SPLASH_PATH, SPLASH_PORT, parseSplashTarget } from "./vitoproxy-splash.mjs";
import { SEARCH_PATH, SEARCH_PORT, parseSearchTarget } from "./vitoproxy-searchroute.mjs";
import { renderHandoff } from "./vitoproxy-handoff.mjs";

export const HANDOFF_DIR = "/run/vitoproxy";
export const HANDOFF_FILE = `${HANDOFF_DIR}/handoff.json`;
export const LOG_DIR = "/var/log/vitoproxy";
export const CA_DIR = "/ca";
export const REAP_MIN_AGE_MS = 15 * 60_000;

export const names = (runId) => {
  assert(typeof runId === "string", `names builds docker names from ${typeof runId}, and callers hand it the run's id from the CLI or the probe`);
  const pair = { network: `vito-net-${runId}`, container: `vito-proxy-${runId}` };
  assert(pair.network !== pair.container, `names gave the network and the container the same name for run ${runId}, and a container sharing its network's name would collide in docker's namespace`);
  return pair;
};

function labels(now) {
  assert(Number.isFinite(now), `labels stamps the run at ${now}, and callers hand it the epoch milliseconds the run started`);
  const args = ["--label", `${PROXY_LABEL}=1`, "--label", `${PROXY_LABEL_START}=${Math.floor(now / 1000)}`];
  assert(args.every((a) => a === "--label" || a.includes("=")), `labels built ${JSON.stringify(args)} with an element that is neither a --label nor a key=value, and a stray element would shift docker's argv`);
  return args;
}

function runArgs({ runId, image, command, caDir, logDir, now, npm, addHosts, embed, systemOne, splash, search }) {
  const { container } = names(runId);
  const args = [
    "run", "-d", "--name", container, ...labels(now),
    "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--tmpfs", `${HANDOFF_DIR}:mode=0700,size=1m`,
    "--tmpfs", "/tmp:mode=1777,size=16m",
    ...addHosts.flatMap((h) => ["--add-host", h]),
    ...(npm ? ["-e", "VITO_NPM_ROUTE=1"] : []),
    ...(embed ? ["-e", `VITO_EMBED_ROUTE=${embed}`] : []),
    ...(systemOne ? ["-e", `VITO_SYSTEMONE_ROUTE=${systemOne}`] : []),
    ...(splash ? ["-e", `VITO_SPLASH_ROUTE=${splash}`] : []),
    ...(search ? ["-e", `VITO_SEARXNG_ROUTE=${search}`] : []),
    "-v", `${caDir}:${CA_DIR}:ro`,
    "-v", `${logDir}:${LOG_DIR}`,
    image, ...command,
  ];
  assert(args.every((a) => typeof a === "string"), `runArgs built ${args.filter((a) => typeof a !== "string").length} argv elements that are not strings, and docker refuses an argv it cannot stringify`);
  assert(args.includes(container), `runArgs left the run's container name out of its argv, and a container docker cannot name would never join the network`);
  return args;
}

const LOOPBACK = "127.0.0.1,localhost,::1";

function assertRouteTarget(name, spec, parse) {
  assert(typeof name === "string", `assertRouteTarget checks the ${name} route, and startProxy names each route it validates`);
  assert(typeof parse === "function", `assertRouteTarget parses with ${typeof parse}, and startProxy hands it the route's host:port parser`);
  if (spec && !parse(spec)) throw new VitoProxyError(`${name} route target '${spec}' is not host:port`);
}

export function sandboxEnv() {
  const url = `http://${NETWORK_ALIAS}:${PROXY_PORT}`;
  const ca = `${CA_DIR}/ca.crt`;
  const env = {
    HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url,
    NODE_USE_ENV_PROXY: "1", NODE_OPTIONS: "--disable-warning=UNDICI-EHPA", NO_PROXY: LOOPBACK, no_proxy: LOOPBACK,
    NODE_EXTRA_CA_CERTS: ca, SSL_CERT_FILE: ca, CURL_CA_BUNDLE: ca, GIT_SSL_CAINFO: ca, REQUESTS_CA_BUNDLE: ca,
    npm_config_cafile: ca, NPM_CONFIG_CAFILE: ca,
    CEZ_ENV_PASSTHROUGH: "SSL_CERT_FILE,CURL_CA_BUNDLE,GIT_SSL_CAINFO,REQUESTS_CA_BUNDLE",
  };
  assert(Object.values(env).every((v) => v.length > 0), `sandboxEnv left ${Object.values(env).filter((v) => v.length === 0).length} variables empty, and an empty env value would hand the sandbox a setting that means nothing`);
  assert(Object.values(env).every((v) => !v.includes(" ")), `sandboxEnv set a value containing a space, and docker -e would parse a spaced value as two settings`);
  return env;
}

export function sandboxNetwork(runId) {
  assert(typeof runId === "string", `sandboxNetwork joins ${typeof runId} to the run's network, and callers hand it the run's id`);
  const network = names(runId).network;
  assert(network.startsWith("vito-net-"), `sandboxNetwork returned ${network}, and a network without the run's prefix would join the sandbox to a network the run never created`);
  return network;
}

function assertLogDirShared({ docker, container, runId, logDir }) {
  assert(typeof docker === "function", `assertLogDirShared tests through ${typeof docker}, and startProxy hands it the docker runner it started the proxy with`);
  assert(typeof container === "string", `assertLogDirShared looks inside ${typeof container}, and the sentinel is tested in the container startProxy created`);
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

export function startProxy({ docker, runId, image, command, caDir, logDir, grants, npm = false, addHosts = [], embed = null, systemOne = null, splash = null, search = null, now = Date.now() }) {
  assert(typeof docker === "function", `startProxy starts the proxy with ${typeof docker}, and callers hand it the docker runner`);
  assert(typeof logDir === "string", `startProxy shares ${typeof logDir} into the container, and the log directory the proxy writes must be a path on both sides`);
  assertRouteTarget("embed", embed, parseEmbedTarget);
  assertRouteTarget("systemone", systemOne, parseSystemOneTarget);
  assertRouteTarget("splash", splash, parseSplashTarget);
  assertRouteTarget("search", search, parseSearchTarget);
  if (!Array.isArray(command) || command.length === 0) throw new VitoProxyError("no proxy command — pass the argv the container runs, for example node /app/server.mjs");
  if (grants.length === 0) throw new VitoProxyError("no granted secrets — pass the grants resolved for this run, since a proxy with none injects nothing");
  const { network, container } = names(runId);
  try {
    docker(["network", "create", "--internal", ...labels(now), network]);
    docker(runArgs({ runId, image, command, caDir, logDir, now, npm, addHosts, embed, systemOne, splash, search }));
    docker(["network", "connect", "--alias", NETWORK_ALIAS, network, container]);
    assertLogDirShared({ docker, container, runId, logDir });
    const write = `umask 077 && cat > ${HANDOFF_FILE}.tmp && mv ${HANDOFF_FILE}.tmp ${HANDOFF_FILE}`;
    docker(["exec", "-i", container, "sh", "-c", write], { input: renderHandoff(grants) });
  } catch (e) {
    stopProxy({ docker, runId });
    throw e;
  }
  return { network, container, npmRoute: npm ? { env: vitoproxyNpmClientEnv(`${CA_DIR}/ca.crt`) } : null, embedRoute: embed ? { forward: `${NETWORK_ALIAS}:${EMBED_PORT}`, path: EMBED_PATH } : null, systemOneRoute: systemOne ? { forward: `${NETWORK_ALIAS}:${SYSTEMONE_PORT}`, path: SYSTEMONE_PATH } : null, splashRoute: splash ? { forward: `${NETWORK_ALIAS}:${SPLASH_PORT}`, path: SPLASH_PATH, target: splash } : null, searchRoute: search ? { forward: `${NETWORK_ALIAS}:${SEARCH_PORT}`, path: SEARCH_PATH } : null };
}

export function stopProxy({ docker, runId, sleep, log = stderrLog }) {
  assert(typeof docker === "function", `stopProxy stops the proxy with ${typeof docker}, and callers hand it the docker runner that started it`);
  assert(typeof runId === "string", `stopProxy names the run's container from ${typeof runId}, and the names must match the ones startProxy created`);
  const { network, container } = names(runId);
  const gone = removeContainers({ docker, names: [container], sleep });
  if (!gone) log(`the container ${container} was not confirmed removed: docker did not confirm it is gone, so it may still be running`);
  removeNetwork({ docker, network, sleep, log });
}

export function withProxy(options, fn) {
  assert(typeof fn === "function", `withProxy runs ${typeof fn} inside the proxy's life, and callers hand it the work the run does under the proxy`);
  assert(typeof options === "object", `withProxy arms the proxy from ${typeof options}, and callers hand it the options startProxy needs`);
  let result;
  const done = () => {
    assert(typeof options === "object", `done stops the proxy it was armed for, and withProxy arms it from the options startProxy needs`);
    assert(typeof options.docker === "function", `done stops the run through ${typeof options.docker}, and the proxy it stops was started with the same runner`);
    stopProxy(options);
  };
  try {
    result = fn(startProxy(options));
  } catch (e) {
    done();
    throw e;
  }
  if (result && typeof result.then === "function") return result.finally(done);
  done();
  return result;
}

function safe(docker, args) {
  assert(typeof docker === "function", `safe asks ${typeof docker} for output it may not get, and reapStale hands it the docker runner`);
  assert(Array.isArray(args), `safe asks docker for ${typeof args}, and every caller builds an argv array for it`);
  try {
    return docker(args);
  } catch {
    return "";
  }
}

function aged(docker, probe, age) {
  const { inspect, labelPath, id } = probe;
  const { now, minAgeMs } = age;
  assert(Array.isArray(inspect), `aged inspects with ${typeof inspect}, and reapStale hands it the docker inspect argv for containers and networks alike`);
  assert(Number.isFinite(minAgeMs), `aged weighs age against ${minAgeMs}ms, and reapStale hands it the age a stale run must have passed`);
  const out = safe(docker, [...inspect, id, "--format", `{{index ${labelPath} "${PROXY_LABEL_START}"}}`]).trim();
  const started = Number(out);
  return out !== "" && Number.isFinite(started) && now / 1000 - started >= minAgeMs / 1000;
}

export function reapStale({ docker, now = Date.now(), minAgeMs = REAP_MIN_AGE_MS }) {
  assert(typeof docker === "function", `reapStale reaps through ${typeof docker}, and callers hand it the docker runner`);
  assert(Number.isFinite(now), `reapStale weighs age at ${now}ms, and callers hand it the epoch milliseconds to compare against`);
  const removed = [];
  const ps = safe(docker, ["ps", "-a", "--filter", `label=${PROXY_LABEL}=1`, "--format", "{{.ID}}|{{.State}}"]);
  for (const line of ps.split("\n").filter(Boolean)) {
    const [id, state] = line.split("|");
    if (state !== "running" && aged(docker, { inspect: ["inspect"], labelPath: ".Config.Labels", id }, { now, minAgeMs })) {
      safe(docker, ["rm", "-f", id]);
      removed.push(id);
    }
  }
  const nets = safe(docker, ["network", "ls", "--filter", `label=${PROXY_LABEL}=1`, "--format", "{{.Name}}"]);
  for (const name of nets.split("\n").filter(Boolean)) {
    if (!aged(docker, { inspect: ["network", "inspect"], labelPath: ".Labels", id: name }, { now, minAgeMs })) continue;
    safe(docker, ["network", "rm", name]);
    removed.push(name);
  }
  return removed;
}
