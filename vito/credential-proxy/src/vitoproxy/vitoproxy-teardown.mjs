import assert from "node:assert/strict";

export const GONE_TIMEOUT_MS = 10000;
export const GONE_POLL_MS = 100;
export const NETWORK_RM_ATTEMPTS = 5;
export const NETWORK_RETRY_MS = 500;
export const TEARDOWN_MAX_WAIT_MS = GONE_TIMEOUT_MS + NETWORK_RM_ATTEMPTS * NETWORK_RETRY_MS;

const ENDPOINT_IDS = "{{range $id, $c := .Containers}}{{$id}} {{end}}";

export function realSleep(ms) {
  assert(Number.isFinite(ms) && ms >= 0, `a teardown sleep waits ${JSON.stringify(ms)} milliseconds, and a poll interval is a finite non-negative number`);
  const waited = Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  assert(waited === "timed-out" || waited === "ok", `a teardown sleep ends on its clock or a wake, got ${JSON.stringify(waited)}`);
  return waited;
}

export function stderrLog(line) {
  assert(typeof line === "string", `the teardown line is ${JSON.stringify(line)}, not the string an operator reads — every caller hands stderrLog a sentence it built itself`);
  const written = process.stderr.write(`vito: ${line}\n`);
  assert(typeof written === "boolean", `the stderr write answered ${typeof written}, not a boolean — a stream write always reports whether it took the line`);
  return written;
}

function attempt(docker, args) {
  assert(typeof docker === "function", `a teardown docker command runs ${typeof docker}, and the lifecycle injects the docker it started the run with`);
  assert(Array.isArray(args) && args.length > 0, `a teardown docker command is ${JSON.stringify(args)}, and a docker invocation names at least its subcommand`);
  try {
    return { out: docker(args, { quiet: true }) };
  } catch (e) {
    return { error: e };
  }
}

function inspectGone(docker, name) {
  assert(typeof docker === "function", `a container is checked for gone-ness by ${typeof docker}, and the lifecycle injects the docker it started the run with`);
  assert(typeof name === "string" && name.length > 0, `a container is checked for gone-ness by the name ${JSON.stringify(name)}, and the run checks the container it started`);
  const inspected = attempt(docker, ["inspect", name, "--format", "{{.Id}}"]);
  if (inspected.error !== undefined) {
    if (/no such object|not found/i.test(inspected.error.message)) return { gone: true, failed: false };
    return { gone: false, failed: true };
  }
  const id = String(inspected.out ?? "").trim();
  return { gone: id === "", failed: false };
}

export function removeContainers({ docker, names, sleep = realSleep, timeoutMs = GONE_TIMEOUT_MS }) {
  assert(typeof docker === "function", `a container removal runs ${typeof docker}, and the lifecycle injects the docker it started the run with`);
  assert(Array.isArray(names) && names.every((name) => typeof name === "string" && name.length > 0), `the containers a run removes are named, got ${JSON.stringify(names)}`);
  for (const name of names) attempt(docker, ["rm", "-f", name]);
  const maxPolls = Math.ceil(timeoutMs / GONE_POLL_MS);
  let gone = true;
  for (const name of names) {
    let state = { gone: false, failed: false };
    for (let poll = 0; poll < maxPolls; poll += 1) {
      state = inspectGone(docker, name);
      if (state.gone || state.failed) break;
      sleep(GONE_POLL_MS);
    }
    const confirmed = state.gone || inspectGone(docker, name).gone;
    gone = gone && confirmed;
  }
  assert(typeof gone === "boolean", `removing the run's containers answers with ${typeof gone}, and every container is confirmed or not`);
  return gone;
}

function detachEndpoints(docker, network) {
  assert(typeof docker === "function", `an endpoint detach runs ${typeof docker}, and the lifecycle injects the docker it started the run with`);
  assert(typeof network === "string" && network.length > 0, `endpoints are detached from the network ${JSON.stringify(network)}, and the run detaches the network it created`);
  const listed = attempt(docker, ["network", "inspect", network, "--format", ENDPOINT_IDS]);
  const ids = String(listed.out ?? "").split(/\s+/).filter(Boolean);
  assert(listed.error === undefined || ids.length === 0, `a network inspect of ${JSON.stringify(network)} that failed detaches nothing, and no endpoint id is trusted from it`);
  for (const id of ids) attempt(docker, ["network", "disconnect", "-f", network, id]);
}

export function removeNetwork({ docker, network, sleep = realSleep, log = stderrLog }) {
  assert(typeof docker === "function", `the network is removed by ${typeof docker}, and the lifecycle injects the docker it started the run with`);
  assert(typeof network === "string" && network.length > 0, `the network is removed by the name ${JSON.stringify(network)}, and the run removes the network it created`);
  let last;
  for (let n = 1; n <= NETWORK_RM_ATTEMPTS; n += 1) {
    if (n === NETWORK_RM_ATTEMPTS) detachEndpoints(docker, network);
    last = attempt(docker, ["network", "rm", network]);
    if (!last.error) return true;
    if (/no such network|not found/i.test(last.error.message)) return true;
    if (!/active endpoints/i.test(last.error.message)) break;
    if (n < NETWORK_RM_ATTEMPTS) sleep(NETWORK_RETRY_MS);
  }
  log(`the network ${network} was not removed: ${last.error.message}`);
  return false;
}
