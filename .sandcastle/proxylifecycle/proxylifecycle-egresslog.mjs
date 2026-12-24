import assert from "node:assert";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { egressLogDir, EGRESS_ALIAS, GH_RW_ALIAS, NETWORK_ALIAS, OBSIDIAN_ALIAS, EGRESS_PORT, PROXY_LABEL, PROXY_LABEL_STAGE, PROXY_LABEL_START, ProxyConfigError } from "./proxylifecycle-shared.mjs";
import { containerNetworks, waitUntilRunning } from "./proxylifecycle-docker.mjs";
import { probeInContainer, refuseFailedProof } from "./proxylifecycle-egress.mjs";
import { describeFailedStart } from "./proxylifecycle-postmortem.mjs";

export const EGRESS_LABEL = "runpi.egresslog";
export const EGRESS_NAME_PREFIX = "rpi-egress-";
export const EGRESS_LOG_FILE = "egress.log";
const SCRIPT = fileURLToPath(new URL("./proxylifecycle-egressproxy.mjs", import.meta.url));
const NO_PROXY = [NETWORK_ALIAS, GH_RW_ALIAS, OBSIDIAN_ALIAS, "localhost", "127.0.0.1"].join(",");
const PROBE_HOST = "example.com";
const DIRECT_DIAL = { host: "1.1.1.1", port: 443 };

export function egressClientEnv() {
  const url = `http://${EGRESS_ALIAS}:${EGRESS_PORT}`;
  const env = {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    NO_PROXY,
    no_proxy: NO_PROXY,
    NODE_USE_ENV_PROXY: "1",
  };
  assert(env.HTTP_PROXY === env.HTTPS_PROXY && env.http_proxy === env.HTTPS_PROXY && env.https_proxy === env.HTTPS_PROXY, "every proxy variable points a client at the same sidecar");
  assert(env.NO_PROXY === env.no_proxy && [NETWORK_ALIAS, GH_RW_ALIAS, OBSIDIAN_ALIAS].every((alias) => env.NO_PROXY.split(",").includes(alias)), `the sidecars are exempt from the proxy in both casings, got ${env.NO_PROXY} and ${env.no_proxy}`);
  return env;
}

export function defaultEgressLogDir() {
  const dir = egressLogDir();
  assert(isAbsolute(dir), `the default log directory is absolute, as the sidecar's bind mount needs, got ${dir}`);
  assert(dir.length > 0, `the default log directory is a real path, got length ${dir.length}`);
  return dir;
}

function sleepSync(ms) {
  assert(Number.isInteger(ms) && ms >= 0, `the synchronous wait is a non-negative whole number of milliseconds, got ${ms}`);
  const status = Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  assert(status === "ok" || status === "timed-out" || status === "not-equal", "the synchronous wait returned a known Atomics status");
}

function isFreshProbeRecord(line, sinceMs) {
  assert(typeof line === "string", `the freshness gate judges one log line at a time, got ${typeof line}`);
  assert(Number.isInteger(sinceMs) && sinceMs > 0, `the freshness gate compares record timestamps against the run's start instant in milliseconds, got ${JSON.stringify(sinceMs)}`);
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    return false;
  }
  if (rec === null || typeof rec !== "object" || rec.fqdn !== PROBE_HOST) return false;
  const ts = Date.parse(rec.ts);
  return !Number.isNaN(ts) && ts >= sinceMs;
}

function hasLoggedProbe(logDir, sinceMs) {
  assert(logDir.length > 0 && !logDir.includes("\n"), `the log probe reads one named directory, got ${JSON.stringify(logDir)}`);
  assert(PROBE_HOST.includes("."), "the fqdn the probe matches on is qualified, so an empty one cannot match every log line");
  assert(Number.isInteger(sinceMs) && sinceMs > 0, `the freshness gate judges records against the run's own start instant in milliseconds, got ${JSON.stringify(sinceMs)}`);
  const logPath = join(logDir, EGRESS_LOG_FILE);
  for (let i = 0; i < 20; i++) {
    if (existsSync(logPath)) {
      const text = readFileSync(logPath, "utf8");
      if (text.split("\n").some((l) => isFreshProbeRecord(l, sinceMs))) {
        return true;
      }
    }
    sleepSync(250);
  }
  return false;
}

export function assertEgressMembership(runDocker, container, expected) {
  assert(expected.length > 0, `membership is judged against at least one network, got ${expected.length}`);
  assert(expected.every((name) => typeof name === "string" && name.length > 0 && !/\s/.test(name)), `every network the sidecar is judged against is one whitespace-free name, got ${JSON.stringify(expected)}`);
  const got = containerNetworks(runDocker, container);
  const want = [...expected].sort();
  if (got.join(" ") !== want.join(" ")) {
    throw new ProxyConfigError(`the egress logging proxy ${container} is on networks [${got.join(", ")}], expected exactly [${want.join(", ")}] — it is the one door out of the internal run network`);
  }
}

export function removeEgressSidecar(runDocker, name, warn) {
  assert(typeof runDocker === "function", `the egress sidecar removal is driven by a runner function (got ${typeof runDocker})`);
  assert(name.startsWith(EGRESS_NAME_PREFIX), `the removal names the egress sidecar it removes, got ${JSON.stringify(name)} against ${EGRESS_NAME_PREFIX}`);
  assert(typeof warn === "function", `a removal that does not land on the first try reports itself through a function (got ${typeof warn})`);
  try {
    runDocker(["rm", "-f", name]);
  } catch (refused) {
    let killNote = "";
    try {
      runDocker(["kill", name]);
    } catch (e) {
      killNote = `, and docker kill refused too (${e.message})`;
    }
    try {
      runDocker(["rm", "-f", name]);
    } catch (e) {
      warn(`credproxy: egress proxy ${name} could not be removed (docker rm -f: ${refused.message}; after docker kill: ${e.message}${killNote}) — it may still be up, holding the ${EGRESS_ALIAS} alias and the run network; on the host or the Colima VM, where these docker calls run, remove it with: docker rm -f ${name}\n`);
    }
  }
}

export async function startEgressSidecar(runDocker, { network, runId, started, image, logDir, maxBytes, keep }) {
  if (!image) throw new ProxyConfigError("the egress logging proxy needs an image with node (egressLog.image)");
  assert(image.length > 0, `the sidecar is created from an image that was named, got ${JSON.stringify(image)}`);
  assert(runId.length > 0, `the sidecar is created for a named run, got ${JSON.stringify(runId)}`);
  assert(network.length > 0, `the sidecar is attached to a named network, got ${JSON.stringify(network)}`);
  assert(logDir.length > 0, `the sidecar writes its log to a named directory, got ${JSON.stringify(logDir)}`);
  const name = `${EGRESS_NAME_PREFIX}${runId}`;
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  chmodSync(logDir, 0o700);
  const teardown = async () => {
    assert(name.startsWith(EGRESS_NAME_PREFIX), `teardown removes the egress sidecar it created, not another container, got ${name} against ${EGRESS_NAME_PREFIX}`);
    assert(runId.length > 0, `the sidecar teardown names the run the container belongs to, got ${JSON.stringify(runId)}`);
    removeEgressSidecar(runDocker, name, (line) => process.stderr.write(line));
  };
  try {
    const user = typeof process.getuid === "function" ? ["--user", `${process.getuid()}:${process.getgid()}`] : [];
    runDocker(["create", "--name", name, "--network", network, "--network-alias", EGRESS_ALIAS, ...user,
      "--label", `${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--label", `${PROXY_LABEL_START}=${started}`, "--label", `${EGRESS_LABEL}=1`,
      "-v", `${logDir}:/var/log/egress`,
      "-e", `EGRESS_PORT=${EGRESS_PORT}`, "-e", "EGRESS_LOG=/var/log/egress/" + EGRESS_LOG_FILE,
      ...(maxBytes ? ["-e", `EGRESS_LOG_MAX_BYTES=${maxBytes}`] : []), ...(keep ? ["-e", `EGRESS_LOG_KEEP=${keep}`] : []),
      "--entrypoint", "node", image, "/egressproxy.mjs"]);
    runDocker(["cp", SCRIPT, `${name}:/egressproxy.mjs`]);
    runDocker(["network", "connect", "bridge", name]);
    runDocker(["start", name]);
    const verdict = await waitUntilRunning(runDocker, name);
    if (verdict) throw new ProxyConfigError(await describeFailedStart(runDocker, name, verdict, image));
    assertEgressMembership(runDocker, name, [network, "bridge"]);
    const logPath = join(logDir, EGRESS_LOG_FILE);
    const sidecar = { container: name, logPath, logDir, env: egressClientEnv(), teardown };
    assert(sidecar.container.startsWith(EGRESS_NAME_PREFIX), `the sidecar it hands back is the egress sidecar it created, got ${sidecar.container} against ${EGRESS_NAME_PREFIX}`);
    const { HTTPS_PROXY: clientProxy } = sidecar.env;
    assert(clientProxy.includes(EGRESS_ALIAS), `the client env it hands back points at the alias the sidecar answers on, got ${clientProxy} against ${EGRESS_ALIAS}`);
    return sidecar;
  } catch (e) {
    await teardown();
    throw e;
  }
}

export function egressProbeScript() {
  const dial = `timeout 5 bash -c 'exec 3<>/dev/tcp/${DIRECT_DIAL.host}/${DIRECT_DIAL.port}' >/dev/null 2>&1 && echo "direct reachable" || echo "direct blocked"`;
  const via = `for i in $(seq 1 20); do exec 3<>/dev/tcp/${EGRESS_ALIAS}/${EGRESS_PORT} 2>/dev/null && break; sleep 0.5; done; printf "CONNECT ${PROBE_HOST}:443 HTTP/1.1\\r\\nHost: ${PROBE_HOST}:443\\r\\n\\r\\n" >&3 && head -n 1 <&3 | cut -c1-40`;
  const script = `${dial}\necho "via-proxy $(timeout 25 bash -c '${via}' 2>&1 | head -n 1)"`;
  assert(script.includes(`/dev/tcp/${DIRECT_DIAL.host}/${DIRECT_DIAL.port}`) && script.includes(`CONNECT ${PROBE_HOST}:443`), `the probe dials the blocked address directly and tunnels through the sidecar, got ${script} for ${DIRECT_DIAL.host}:${DIRECT_DIAL.port} and ${PROBE_HOST}`);
  assert(script.split("\n").length === 2, "the probe reports the direct dial and the proxied tunnel, one line each");
  return script;
}

function startStampMs(started) {
  assert(typeof started === "string" && /^\d+$/.test(started), `the probe dates log records against the run's own start stamp, got ${JSON.stringify(started)} — a record it cannot date cannot prove this run's tunnel was logged`);
  const sinceMs = Number(started) * 1000;
  assert(Number.isFinite(sinceMs) && sinceMs > 0, `the start stamp converts to a positive millisecond instant, got ${JSON.stringify(started)}`);
  return sinceMs;
}

export function runEgressLogProbe({ runDocker, network, image, logDir, log, started }) {
  assert(typeof log === "function", "the probe reports its verdict through a log function");
  assert(logDir.length > 0, `the probe reads the log the sidecar writes into a named directory, got ${JSON.stringify(logDir)}`);
  assert(network.length > 0, `the probe runs in a named network, got ${JSON.stringify(network)}`);
  assert(image.length > 0, `the probe runs from a named image, got ${JSON.stringify(image)}`);
  const sinceMs = startStampMs(started);
  const out = probeInContainer({ runDocker, network, image, script: egressProbeScript() });
  const readable = /^direct (reachable|blocked)/m.test(out) && /^via-proxy/m.test(out);
  const direct = /^direct reachable/m.test(out) ? "reachable" : "blocked";
  const connected = /^via-proxy HTTP\/1\.[01] 200/m.test(out);
  const logged = connected && hasLoggedProbe(logDir, sinceMs);
  log(`AFK egress: direct-dial ${direct} (expected blocked)`);
  log(`AFK egress: via-proxy ${connected ? "connected" : "no tunnel"}, logged ${logged ? "yes" : "no"}`);
  const verdict = { ok: readable && direct === "blocked" && connected && logged, readable, direct, connected, logged };
  assert(["reachable", "blocked"].includes(verdict.direct), `the direct dial resolves to exactly one of the two verdicts, got ${verdict.direct}`);
  assert(!verdict.logged || verdict.connected, "a logged tunnel implies a connected tunnel");
  return verdict;
}

export async function startEgressIfAsked(runDocker, opts, { store, networkName, runId, started, internal, teardown }) {
  assert(opts !== null, "the sidecar start is given an options object");
  assert(typeof opts === "object", "the sidecar start is given an options object, not a scalar");
  if (!opts.egressLog) return null;
  assert(networkName.length > 0, `a sidecar that is asked for is attached to a named run network, got ${JSON.stringify(networkName)}`);
  assert(runId.length > 0, `and the network it joins is the one this run owns, got ${JSON.stringify(runId)}`);
  try {
    if (!internal) throw new ProxyConfigError("egressLog needs internalNetwork: without --internal the container could dial around the logging proxy");
    const { image, dir, maxBytes, keep } = opts.egressLog;
    const sidecar = await startEgressSidecar(runDocker, { network: networkName, runId, started, image: image ?? store.image, logDir: dir ?? defaultEgressLogDir(), maxBytes, keep });
    assert(sidecar.container.startsWith(EGRESS_NAME_PREFIX), `the egress log sidecar it hands back is the container it created, got ${sidecar.container} against ${EGRESS_NAME_PREFIX}`);
    return sidecar;
  } catch (e) {
    await teardown();
    throw e;
  }
}

export async function proveEgressLog(runDocker, opts, egress, { network, teardown, store, started }) {
  if (!egress || !opts.egressLog.probe) return;
  assert(egress.logPath.length > 0 && network.length > 0, `the proof judges the log the sidecar writes, on the network it was attached to, got ${JSON.stringify(egress.logPath)} and ${JSON.stringify(network)}`);
  assert(typeof started === "string" && /^\d+$/.test(started), `the proof dates the log records against the run's own start stamp, got ${JSON.stringify(started)} — without it a record from an earlier run could pass for this run's`);
  const { probe } = opts.egressLog;
  const verdict = runEgressLogProbe({ runDocker: (a) => String(runDocker(a)), network, image: opts.egressLog.image ?? store.image, logDir: egress.logDir, log: probe.log, started });
  assert(!verdict.logged || existsSync(egress.logPath), `a logged verdict rests on a log file the sidecar actually wrote, got ${verdict.logged} for ${egress.logPath}`);
  const { ok } = verdict;
  if (ok) return;
  await refuseFailedProof(verdict, teardown, verdict.readable
    ? "the egress log probe failed: a direct dial skipped the proxy or a proxied connection was not logged — the egress lines above name which"
    : "the egress log probe failed: the probe produced no readable output, so neither blocking nor logging was proved");
}
