export const GONE_TIMEOUT_MS = 10000;
export const GONE_POLL_MS = 100;
export const NETWORK_RM_ATTEMPTS = 5;
export const NETWORK_RETRY_MS = 500;
export const TEARDOWN_MAX_WAIT_MS = GONE_TIMEOUT_MS + NETWORK_RM_ATTEMPTS * NETWORK_RETRY_MS;

const ENDPOINT_IDS = "{{range $id, $c := .Containers}}{{$id}} {{end}}";

export const realSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const stderrLog = (line) => process.stderr.write(`vito: ${line}\n`);

function attempt(docker, args) {
  try {
    return { out: docker(args, { quiet: true }) };
  } catch (e) {
    return { error: e };
  }
}

function isGone(docker, name) {
  const r = attempt(docker, ["inspect", name, "--format", "{{.Id}}"]);
  return r.error !== undefined || String(r.out ?? "").trim() === "";
}

export function removeContainers({ docker, names, sleep = realSleep, timeoutMs = GONE_TIMEOUT_MS }) {
  for (const name of names) attempt(docker, ["rm", "-f", name]);
  let gone = true;
  for (const name of names) {
    let missing = false;
    for (let waited = 0; ; waited += GONE_POLL_MS) {
      missing = isGone(docker, name);
      if (missing || waited >= timeoutMs) break;
      sleep(GONE_POLL_MS);
    }
    gone = gone && missing;
  }
  return gone;
}

function detachEndpoints(docker, network) {
  const listed = attempt(docker, ["network", "inspect", network, "--format", ENDPOINT_IDS]);
  for (const id of String(listed.out ?? "").split(/\s+/).filter(Boolean)) attempt(docker, ["network", "disconnect", "-f", network, id]);
}

export function removeNetwork({ docker, network, sleep = realSleep, log = stderrLog }) {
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
