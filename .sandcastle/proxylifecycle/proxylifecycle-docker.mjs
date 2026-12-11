import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { PROXY_LABEL, PROXY_LABEL_STAGE, PROXY_LABEL_START, REAP_MIN_AGE_MS, STATE_PROBE_FMT, ProxyConfigError } from "./proxylifecycle-shared.mjs";

export function sleep(ms) {
  assert(Number.isFinite(ms) && ms >= 0, `sleep waits a finite non-negative number of milliseconds (got ${String(ms)})`);
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    assert(typeof timer?.unref === "function", "sleep arms a cancellable Node timer");
  });
}

function dockerCliError(args, result, binary) {
  assert(Array.isArray(args) && args.length > 0, `a docker failure names at least one argv element (got ${JSON.stringify(args)})`);
  assert(result !== null && typeof result.status === "number", `a docker failure carries the exit status it failed with (got ${String(result?.status)})`);
  const detail = binary ? (result.stderr || Buffer.alloc(0)).toString("utf8") : (result.stderr || result.stdout || "").trim();
  const err = new ProxyConfigError(`docker ${args[0]} failed: ${detail}`);
  err.dockerArgs = args;
  assert(err.dockerArgs === args, "the docker failure carries the argv that failed");
  return err;
}

export function dockerCli(args) {
  assert(Array.isArray(args) && args.length > 0, `a docker invocation names at least one argv element (got ${JSON.stringify(args)})`);
  const binary = args[0] === "cp" && args[args.length - 1] === "-";
  const r = spawnSync("docker", args, binary ? {} : { encoding: "utf8" });
  if (r.status !== 0) throw dockerCliError(args, r, binary);
  assert(!binary || Buffer.isBuffer(r.stdout), `a binary docker result arrives as a buffer to decode (got ${typeof r.stdout})`);
  return binary ? r.stdout.toString("latin1") : (r.stdout ?? "");
}

export function dockerOut(runDocker, args) {
  assert(typeof runDocker === "function", `a docker read is driven by a runner function (got ${typeof runDocker})`);
  assert(Array.isArray(args) && args.length > 0, `a docker read names at least one argv element (got ${JSON.stringify(args)})`);
  let out;
  try {
    out = runDocker(args);
  } catch (e) {
    return "";
  }
  assert(typeof out === "string", "a docker read yields text even when the read failed");
  return out;
}

function labelValue(runDocker, inspectArgs, labelPath, label) {
  assert(Array.isArray(inspectArgs) && inspectArgs.length > 0, `a label is read with a non-empty inspect argv (got ${JSON.stringify(inspectArgs)})`);
  assert(label.length > 0, `a label read names a non-empty label key (got ${JSON.stringify(label)})`);
  const out = dockerOut(runDocker, [...inspectArgs, "--format", `{{index ${labelPath} "${label}"}}`]).trim();
  if (out === "") return Number.NaN;
  const n = Number(out);
  assert(Number.isFinite(n) || Number.isNaN(n), `a label value is finite or explicitly unreadable (got ${String(n)})`);
  return Number.isFinite(n) ? n : Number.NaN;
}

function reapAgePassed(runDocker, inspectArgs, labelPath, gate) {
  assert(Number.isFinite(gate.now) && gate.now >= 0, `the age gate compares against a real clock reading (got ${String(gate.now)})`);
  assert(Number.isFinite(gate.minAgeMs) && gate.minAgeMs >= 0, `the age gate is a finite non-negative interval (got ${String(gate.minAgeMs)})`);
  const started = labelValue(runDocker, inspectArgs, labelPath, PROXY_LABEL_START);
  const passed = Number.isFinite(started) && gate.now / 1000 - started >= gate.minAgeMs / 1000;
  assert(passed || !Number.isFinite(started) || gate.now / 1000 - started < gate.minAgeMs / 1000, `a passed age gate means the start label ${String(started)} is older than the ${String(gate.minAgeMs)}ms gate read at ${String(gate.now)}`);
  return passed;
}

function bestEffortRemove(runDocker, argv) {
  assert(typeof runDocker === "function", `a best-effort removal is driven by a runner function (got ${typeof runDocker})`);
  assert(Array.isArray(argv) && argv.length > 0, `a best-effort removal names at least one argv element (got ${JSON.stringify(argv)})`);
  try {
    runDocker(argv);
    return true;
  } catch {
    return false;
  }
}

function reapedContainerIds(runDocker, gate) {
  assert(Number.isFinite(gate.minAgeMs) && gate.minAgeMs >= 0, `the container reap is gated by a non-negative age (got ${String(gate.minAgeMs)})`);
  const ps = dockerOut(runDocker, ["ps", "-a", "--filter", `label=${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--format", "{{.ID}}|{{.State}}"]);
  const removed = [];
  const failed = [];
  for (const line of ps.split("\n")) {
    if (!line.trim()) continue;
    const [id, state] = line.split("|");
    if (state === "running") continue;
    if (!reapAgePassed(runDocker, ["inspect", id], ".Config.Labels", gate)) continue;
    if (bestEffortRemove(runDocker, ["rm", "-f", id])) removed.push(id);
    else failed.push(id);
  }
  assert(removed.every((id) => id.length > 0), "every reaped container is named by a non-empty id");
  assert(new Set(removed).size === removed.length, "no container is reaped twice");
  assert(failed.every((id) => id.length > 0 && !removed.includes(id)), `every failed container is named by a non-empty id that is not also reported as reaped, got ${JSON.stringify(failed)} against ${JSON.stringify(removed)}`);
  return { removed, failed };
}

function reapEmptyNetworks(runDocker, gate) {
  assert(Number.isFinite(gate.minAgeMs) && gate.minAgeMs >= 0, `the network reap is gated by a non-negative age (got ${String(gate.minAgeMs)})`);
  const nets = dockerOut(runDocker, ["network", "ls", "--filter", `label=${PROXY_LABEL}=${PROXY_LABEL_STAGE}`, "--format", "{{.Name}}"]);
  const removed = [];
  const failed = [];
  for (const name of nets.split("\n")) {
    if (!name.trim()) continue;
    if (!reapAgePassed(runDocker, ["network", "inspect", name], ".Labels", gate)) continue;
    const members = dockerOut(runDocker, ["network", "inspect", name, "--format", "{{len .Containers}}"]).trim();
    if (members !== "0") continue;
    if (bestEffortRemove(runDocker, ["network", "rm", name])) removed.push(name);
    else failed.push(name);
  }
  assert(removed.every((name) => name.length > 0), "every reaped network is named by a non-empty name");
  assert(new Set(removed).size === removed.length, "no network is reaped twice");
  assert(failed.every((name) => name.length > 0 && !removed.includes(name)), `every failed network is named by a non-empty name that is not also reported as reaped, got ${JSON.stringify(failed)} against ${JSON.stringify(removed)}`);
  return { removed, failed };
}

export function reapOrphans(opts = {}) {
  assert(opts !== null && typeof opts === "object", `the reaper is given an options object (got ${typeof opts})`);
  assert(opts.docker === undefined || typeof opts.docker === "function", "an explicit docker runner is a function");
  const runDocker = opts.docker ?? dockerCli;
  const gate = { now: Date.now(), minAgeMs: opts.minAgeMs ?? REAP_MIN_AGE_MS };
  const containers = reapedContainerIds(runDocker, gate);
  const networks = reapEmptyNetworks(runDocker, gate);
  const report = {
    containers: containers.removed,
    networks: networks.removed,
    failed: { containers: containers.failed, networks: networks.failed },
  };
  assert(Array.isArray(report.failed.containers) && Array.isArray(report.failed.networks), `the reap report names the removals it failed at containers and networks separately, so an empty reap reads differently from a failed one (got ${typeof report.failed.containers} and ${typeof report.failed.networks})`);
  assert(report.containers.length === containers.removed.length && report.networks.length === networks.removed.length, "the reap report accounts for every container and network it reaped");
  return report;
}

export async function waitUntilRunning(runDocker, containerName, attempts = 6) {
  assert(typeof containerName === "string" && containerName.length > 0, `the wait polls a named container (got ${JSON.stringify(containerName)})`);
  assert(Number.isInteger(attempts) && attempts >= 0, `the wait is bounded by a non-negative attempt count (got ${String(attempts)})`);
  for (let i = 0; i < attempts; i++) {
    const state = dockerOut(runDocker, ["inspect", "-f", "{{.State.Running}}", containerName]).trim();
    if (state === "true") return;
    await sleep(500);
  }
  const state = dockerOut(runDocker, ["inspect", "-f", STATE_PROBE_FMT, containerName]).trim();
  const logs = dockerOut(runDocker, ["logs", containerName]);
  assert(state !== "true", `a returned wait verdict means the container never reported running (got ${JSON.stringify(state)})`);
  assert(typeof logs === "string", "a failed-start verdict carries the container's logs as text");
  return { state, logs };
}
