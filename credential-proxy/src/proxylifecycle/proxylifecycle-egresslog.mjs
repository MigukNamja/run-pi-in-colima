import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EGRESS_ALIAS, GH_RW_ALIAS, NETWORK_ALIAS, OBSIDIAN_ALIAS, EGRESS_PORT, PROXY_LABEL, PROXY_LABEL_STAGE, PROXY_LABEL_START, ProxyConfigError } from "./proxylifecycle-shared.mjs";
import { dockerOut, waitUntilRunning } from "./proxylifecycle-docker.mjs";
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
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    NO_PROXY,
    no_proxy: NO_PROXY,
    NODE_USE_ENV_PROXY: "1",
  };
}

export function defaultEgressLogDir(storeDir) {
  return join(storeDir, "egress-log");
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function hasLoggedProbe(logPath) {
  for (let i = 0; i < 20; i++) {
    if (existsSync(logPath) && readFileSync(logPath, "utf8").split("\n").some((l) => l.includes(`"fqdn":"${PROBE_HOST}"`))) return true;
    sleepSync(250);
  }
  return false;
}

function membershipOf(runDocker, container) {
  const out = dockerOut(runDocker, ["inspect", "-f", "{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}", container]);
  return String(out).split(/\s+/).filter(Boolean).sort();
}

export function assertEgressMembership(runDocker, container, expected) {
  const got = membershipOf(runDocker, container);
  const want = [...expected].sort();
  if (got.join(" ") !== want.join(" ")) {
    throw new ProxyConfigError(`the egress logging proxy ${container} is on networks [${got.join(", ")}], expected exactly [${want.join(", ")}] — it is the one door out of the internal run network`);
  }
}

export async function startEgressSidecar(runDocker, { network, runId, started, image, logDir, maxBytes, keep }) {
  if (!image) throw new ProxyConfigError("the egress logging proxy needs an image with node (egressLog.image)");
  const name = `${EGRESS_NAME_PREFIX}${runId}`;
  mkdirSync(logDir, { recursive: true, mode: 0o700 });
  chmodSync(logDir, 0o700);
  const logPath = join(logDir, EGRESS_LOG_FILE);
  const teardown = async () => {
    try {
      runDocker(["rm", "-f", name]);
    } catch (e) {
      process.stderr.write(`credproxy: egress proxy removal failed (${e.message}) — the reaper collects it\n`);
    }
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
    if (verdict) throw new ProxyConfigError(await describeFailedStart(runDocker, name, logDir, verdict, image));
    assertEgressMembership(runDocker, name, [network, "bridge"]);
    return { container: name, logPath, logDir, env: egressClientEnv(), teardown };
  } catch (e) {
    await teardown();
    throw e;
  }
}

export function egressProbeScript() {
  const dial = `timeout 5 bash -c 'exec 3<>/dev/tcp/${DIRECT_DIAL.host}/${DIRECT_DIAL.port}' >/dev/null 2>&1 && echo "direct reachable" || echo "direct blocked"`;
  const via = `for i in $(seq 1 20); do exec 3<>/dev/tcp/${EGRESS_ALIAS}/${EGRESS_PORT} 2>/dev/null && break; sleep 0.5; done; printf "CONNECT ${PROBE_HOST}:443 HTTP/1.1\\r\\nHost: ${PROBE_HOST}:443\\r\\n\\r\\n" >&3 && head -n 1 <&3 | cut -c1-40`;
  return `${dial}\necho "via-proxy $(timeout 25 bash -c '${via}' 2>&1 | head -n 1)"`;
}

export function runEgressLogProbe({ runDocker, network, image, logPath, log }) {
  const out = String(runDocker(["run", "--rm", "--network", network, "--entrypoint", "bash", image, "-c", egressProbeScript()]));
  const direct = /^direct reachable/m.test(out) ? "reachable" : "blocked";
  const connected = /^via-proxy HTTP\/1\.[01] 200/m.test(out);
  const logged = connected && hasLoggedProbe(logPath);
  log(`AFK egress: direct-dial ${direct} (expected blocked)`);
  log(`AFK egress: via-proxy ${connected ? "connected" : "no tunnel"}, logged ${logged ? "yes" : "no"}`);
  return { ok: direct === "blocked" && (!connected || logged), direct, connected, logged };
}

export async function startEgressIfAsked(runDocker, opts, { storeDir, store, networkName, runId, started, internal, teardown }) {
  if (!opts.egressLog) return null;
  try {
    if (!internal) throw new ProxyConfigError("egressLog needs internalNetwork: without --internal the container could dial around the logging proxy");
    const { image, dir, maxBytes, keep } = opts.egressLog;
    return await startEgressSidecar(runDocker, { network: networkName, runId, started, image: image ?? store.image, logDir: dir ?? defaultEgressLogDir(storeDir), maxBytes, keep });
  } catch (e) {
    await teardown();
    throw e;
  }
}

export async function proveEgressLog(runDocker, opts, egress, network, teardown, store) {
  if (!egress || !opts.egressLog.probe) return;
  const { ok } = runEgressLogProbe({ runDocker: (a) => String(runDocker(a)), network, image: opts.egressLog.image ?? store.image, logPath: egress.logPath, log: opts.egressLog.probe.log });
  if (ok) return;
  await teardown();
  throw new ProxyConfigError("the egress log probe failed: a direct dial skipped the proxy or a proxied connection was not logged — the egress lines above name which");
}
