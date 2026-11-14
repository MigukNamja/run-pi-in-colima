import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const CONTAINER_MEMORY = "4g";
export const CONTAINER_MEMORY_BYTES = 4 * 1024 ** 3;
export const CONTAINER_NAME_FILTER = "sandcastle-";
export const SAMPLE_INTERVAL_MS = 10_000;
export const CAP_RETRY_MS = 2_000;
export const STATS_FORMAT = "{{.ID}}|{{.Name}}|{{.MemUsage}}|{{.MemPerc}}|{{.CPUPerc}}|{{.PIDs}}";

function defaultRun(args) {
  const r = spawnSync("docker", args, { encoding: "utf8" });
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error.message) : ""),
  };
}

function message(error) {
  return error && error.message ? error.message : String(error);
}

function docker(run, args) {
  const r = run(args);
  if (r.status !== 0) {
    const detail = String(r.stderr || r.stdout || "").trim();
    throw new Error(`docker ${args[0]} failed: ${detail || `exit ${r.status}`}`);
  }
  return r.stdout ?? "";
}

export function parseStatsLines(text) {
  const samples = [];
  for (const line of String(text ?? "").split("\n")) {
    const parts = line.split("|");
    if (parts.length < 6) continue;
    const container = parts[0].trim();
    if (!container) continue;
    samples.push({
      container,
      name: parts[1].trim(),
      memUsage: parts[2].trim(),
      memPerc: parts[3].trim(),
      cpuPerc: parts[4].trim(),
      pids: parts[5].trim(),
    });
  }
  return samples;
}

function vmguardCollect(S, entries, entry) {
  entries.push({ ts: S.now().toISOString(), run: S.runId, ...entry });
}

function vmguardFlush(S, entries) {
  if (!S.logPath || entries.length === 0) return;
  try {
    S.mkdir(dirname(S.logPath));
    S.append(S.logPath, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  } catch {
  }
}

function vmguardRecord(S, entry) {
  const entries = [];
  vmguardCollect(S, entries, entry);
  vmguardFlush(S, entries);
}

function vmguardDiscover(S) {
  const args = ["ps", "--quiet", "--filter", `network=${S.network}`, "--filter", `name=${CONTAINER_NAME_FILTER}`, "--format", "{{.ID}}"];
  return docker(S.run, args)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function vmguardCapOne(S, entries, id) {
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
  const samples = parseStatsLines(docker(S.run, ["stats", "--no-stream", "--format", STATS_FORMAT, ...ids]));
  for (const sampleLine of samples) vmguardCollect(S, entries, { event: "stats", ...sampleLine });
  if (samples.length === 0) vmguardCollect(S, entries, { event: "stats-unparsed", containers: ids.length });
}

function vmguardTickBody(S, entries) {
  let ids;
  try {
    ids = vmguardDiscover(S);
  } catch (error) {
    vmguardCollect(S, entries, { event: "discover-failed", error: message(error) });
    S.warn(`vmguard: cannot list sandbox containers (${message(error)})`);
    return false;
  }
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
      vmguardCollect(S, entries, { event: "cap-failed", container: id, error: message(error) });
      S.warn(`vmguard: could not cap ${id} at ${S.memory} (${message(error)}) — retrying`);
    }
  }
  try {
    vmguardSample(S, entries, ids);
  } catch (error) {
    vmguardCollect(S, entries, { event: "stats-failed", error: message(error) });
    S.warn(`vmguard: docker stats failed (${message(error)})`);
  }
  return ids.every((id) => S.capped.has(id));
}

function vmguardTick(S) {
  const entries = [];
  const everyCapped = vmguardTickBody(S, entries);
  vmguardFlush(S, entries);
  return everyCapped;
}

function vmguardSchedule(S, delay) {
  if (S.stopped) return;
  S.timer = S.setTimer(() => {
    S.timer = undefined;
    vmguardSchedule(S, vmguardTick(S) ? S.intervalMs : S.retryMs);
  }, delay);
}

function vmguardStop(S) {
  S.stopped = true;
  if (S.timer !== undefined) S.clearTimer(S.timer);
  S.timer = undefined;
  vmguardRecord(S, { event: "stopped", containers: S.capped.size });
}

export function startVmGuard(options = {}) {
  const opt = (key, fallback) => options[key] ?? fallback;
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
  };

  if (options.autoStart ?? true) vmguardSchedule(S, 0);

  return {
    stop: () => vmguardStop(S),
    tick: () => vmguardTick(S),
    runId: S.runId,
    logPath: S.logPath,
    cappedContainers: () => [...S.capped],
  };
}
