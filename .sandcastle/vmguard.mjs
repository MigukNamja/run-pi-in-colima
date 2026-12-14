import assert from "node:assert";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CONTAINER_MEMORY, CONTAINER_MEMORY_BYTES, CONTAINER_NAME_FILTER, CAP_RETRY_MS, SAMPLE_INTERVAL_MS, STATS_FORMAT, defaultRun, docker, message, parseStatsLines } from "./vmguard-docker.mjs";

export { CONTAINER_MEMORY, CONTAINER_MEMORY_BYTES, CONTAINER_NAME_FILTER, SAMPLE_INTERVAL_MS, CAP_RETRY_MS, STATS_FORMAT, parseStatsLines };

function vmguardCollect(S, entries, entry) {
  assert(Array.isArray(entries), `the collector appends into an array, got ${entries === null ? "null" : typeof entries}`);
  assert(entry !== null && typeof entry === "object", `the collector appends an entry object, got ${entry === null ? "null" : typeof entry}`);
  entries.push({ ts: S.now().toISOString(), run: S.runId, ...entry });
}

function vmguardFlush(S, entries) {
  assert(Array.isArray(entries), `the flush writes an array of records, got ${entries === null ? "null" : typeof entries}`);
  assert(typeof S.logPath === "string", `the flush writes to a log path string, got ${typeof S.logPath}`);
  if (!S.logPath || entries.length === 0) return;
  try {
    S.mkdir(dirname(S.logPath));
    S.append(S.logPath, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  } catch (error) {
    if (S.flushWarned) return;
    S.flushWarned = true;
    S.warn(`vmguard: cannot append the sampling log at ${S.logPath} (${message(error)}) — every record from here on goes unsampled`);
  }
}

function vmguardRecord(S, entry) {
  assert(typeof S === "object" && S !== null, `the record reads a guard state object, got ${S === null ? "null" : typeof S}`);
  assert(entry !== null && typeof entry === "object", `the record writes an entry object, got ${entry === null ? "null" : typeof entry}`);
  const entries = [];
  vmguardCollect(S, entries, entry);
  vmguardFlush(S, entries);
}

function vmguardFault(S, entries, record, error) {
  assert(typeof record === "object" && record !== null, `a fault is described by a record object, got ${record === null ? "null" : typeof record}`);
  assert(typeof record.event === "string", `a fault records a named event, got ${typeof record.event}`);
  const why = message(error);
  vmguardCollect(S, entries, { ...record, error: why });
  return why;
}

function vmguardDiscover(S) {
  assert(typeof S.network === "string", `discovery filters on a network name, got ${typeof S.network}`);
  const ids = docker(S.run, ["ps", "--quiet", "--filter", `network=${S.network}`, "--filter", `name=${CONTAINER_NAME_FILTER}`, "--format", "{{.ID}}"])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  assert(Array.isArray(ids), `discovery returns an array of container ids, got ${ids === null ? "null" : typeof ids}`);
  return ids;
}

function vmguardCapOne(S, entries, id) {
  assert(typeof id === "string", `a cap targets a named container, got ${typeof id}`);
  assert(typeof S.memory === "string", `a cap writes a memory size, got ${typeof S.memory}`);
  const raw = docker(S.run, ["inspect", "--format", "{{.HostConfig.Memory}}", id]).trim();
  const current = Number(raw);
  if (!Number.isFinite(current)) throw new Error(`unreadable memory limit '${raw}' on ${id}`);
  if (current > 0 && current <= S.memoryBytes) {
    S.capped.add(id);
    vmguardCollect(S, entries, { event: "cap-present", container: id, memory: current, target: S.memoryBytes });
    return;
  }
  docker(S.run, ["update", "--memory", S.memory, "--memory-swap", S.memory, id]);
  S.capped.add(id);
  vmguardCollect(S, entries, { event: "cap-applied", container: id, memory: current, target: S.memoryBytes });
}

function vmguardSample(S, entries, ids) {
  assert(Array.isArray(ids), `sampling reads an array of container ids, got ${ids === null ? "null" : typeof ids}`);
  const samples = parseStatsLines(docker(S.run, ["stats", "--no-stream", "--format", STATS_FORMAT, ...ids]));
  assert(Array.isArray(samples), `the stats parser returns an array of samples, got ${samples === null ? "null" : typeof samples}`);
  for (const sampleLine of samples) vmguardCollect(S, entries, { event: "stats", ...sampleLine });
  if (samples.length === 0) vmguardCollect(S, entries, { event: "stats-unparsed", containers: ids.length });
}

function vmguardTickBody(S, entries) {
  assert(Array.isArray(entries), `a tick records into an array, got ${entries === null ? "null" : typeof entries}`);
  let ids;
  try {
    ids = vmguardDiscover(S);
  } catch (error) {
    const why = vmguardFault(S, entries, { event: "discover-failed" }, error);
    S.warn(`vmguard: cannot list sandbox containers (${why})`);
    return false;
  }
  assert(Array.isArray(ids), `a tick discovers an array of container ids, got ${ids === null ? "null" : typeof ids}`);
  if (ids.length !== S.discovered) {
    vmguardCollect(S, entries, { event: "discover", containers: ids.length, ids });
    S.discovered = ids.length;
  }
  if (ids.length === 0) return false;
  for (const id of ids) {
    if (S.capped.has(id)) continue;
    try {
      vmguardCapOne(S, entries, id);
    } catch (error) {
      const why = vmguardFault(S, entries, { event: "cap-failed", container: id }, error);
      S.warn(`vmguard: could not cap ${id} at ${S.memory} (${why}) — retrying`);
    }
  }
  try {
    vmguardSample(S, entries, ids);
  } catch (error) {
    const why = vmguardFault(S, entries, { event: "stats-failed" }, error);
    S.warn(`vmguard: docker stats failed (${why})`);
  }
  return ids.every((id) => S.capped.has(id));
}

function vmguardTick(S) {
  assert(typeof S === "object" && S !== null, `a tick reads a guard state object, got ${S === null ? "null" : typeof S}`);
  const entries = [];
  const everyCapped = vmguardTickBody(S, entries);
  assert(typeof everyCapped === "boolean", `a tick reports whether every container is capped, got ${typeof everyCapped}`);
  vmguardFlush(S, entries);
  return everyCapped;
}

function vmguardWait(S, delay) {
  assert(typeof S.setTimer === "function", `the wait arms its timer through the guard's setTimer seam, got ${typeof S.setTimer} — pass setTimeoutFn, or leave it unset for the real setTimeout`);
  assert(Number.isFinite(delay) && delay >= 0, `the wait arms with a finite non-negative delay, got ${delay} — the sample interval and retry delay are counts of milliseconds`);
  return new Promise((done) => {
    S.timer = S.setTimer(done, delay);
  });
}

async function vmguardRunLoop(S) {
  assert(typeof S === "object" && S !== null, `the loop reads the guard state object, got ${S === null ? "null" : typeof S} — startVmGuard builds it and calls the loop itself`);
  assert(typeof S.stopped === "boolean", `the loop runs until the stopped flag flips, got ${typeof S.stopped} — the flag is a boolean the guard's stop sets`);
  let delay = 0;
  while (!S.stopped) {
    await vmguardWait(S, delay);
    S.timer = undefined;
    if (S.stopped) return;
    delay = vmguardTick(S) ? S.intervalMs : S.retryMs;
  }
}

function vmguardStop(S) {
  assert(S.capped instanceof Set, `stopping reads the set of capped containers, got ${S.capped === null ? "null" : typeof S.capped}`);
  assert(typeof S.stopped === "boolean", `stopping reads a boolean stopped flag, got ${typeof S.stopped}`);
  S.stopped = true;
  if (S.timer !== undefined) S.clearTimer(S.timer);
  S.timer = undefined;
  vmguardRecord(S, { event: "stopped", containers: S.capped.size });
}

export function startVmGuard(options = {}) {
  const opt = (key, fallback) => {
    assert(typeof key === "string", `an option is read by name, got ${typeof key}`);
    assert(typeof options === "object" && options !== null, `options are read as an object, got ${options === null ? "null" : typeof options} — pass an options object, or none`);
    return options[key] ?? fallback;
  };
  const nowFn = opt("now", () => new Date());
  const runId = options.runId ?? `${process.pid}-${nowFn().getTime()}`;
  const S = {
    network: opt("network", ""),
    memory: opt("memory", CONTAINER_MEMORY),
    memoryBytes: opt("memoryBytes", CONTAINER_MEMORY_BYTES),
    intervalMs: opt("intervalMs", SAMPLE_INTERVAL_MS),
    retryMs: opt("retryMs", CAP_RETRY_MS),
    logPath: opt("logPath", ""),
    run: opt("run", defaultRun),
    warn: opt("warn", () => {}),
    now: nowFn,
    setTimer: opt("setTimeoutFn", setTimeout),
    clearTimer: opt("clearTimeoutFn", clearTimeout),
    mkdir: opt("mkdirFn", (dir) => mkdirSync(dir, { recursive: true })),
    append: opt("appendFn", appendFileSync),
    runId,
    capped: new Set(),
    discovered: -1,
    stopped: false,
    timer: undefined,
    flushWarned: false,
  };

  assert(Number.isFinite(S.memoryBytes), `the guard enforces a byte ceiling, got ${S.memoryBytes} — pass memoryBytes as a number of bytes`);
  assert(typeof S.memory === "string", `the guard caps at a memory size, got ${typeof S.memory} — pass memory as a docker size, such as "6g"`);
  assert(typeof S.network === "string", `discovery filters on a network name, got ${typeof S.network} — pass network, the run's docker network name`);
  assert(typeof S.logPath === "string", `the guard writes to a log path string, got ${typeof S.logPath} — pass logPath, or leave it unset for no log file`);
  assert(Number.isFinite(S.intervalMs), `the guard waits a finite sample interval, got ${S.intervalMs} — pass intervalMs in milliseconds`);
  assert(Number.isFinite(S.retryMs), `the guard waits a finite retry delay, got ${S.retryMs} — pass retryMs in milliseconds`);

  if (options.autoStart ?? true) void vmguardRunLoop(S);

  return {
    stop: () => vmguardStop(S),
    tick: () => vmguardTick(S),
    runId: S.runId,
    logPath: S.logPath,
    cappedContainers: () => [...S.capped],
  };
}
