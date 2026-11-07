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

export function startVmGuard(options = {}) {
  const network = options.network ?? "";
  const memory = options.memory ?? CONTAINER_MEMORY;
  const memoryBytes = options.memoryBytes ?? CONTAINER_MEMORY_BYTES;
  const intervalMs = options.intervalMs ?? SAMPLE_INTERVAL_MS;
  const retryMs = options.retryMs ?? CAP_RETRY_MS;
  const logPath = options.logPath ?? "";
  const run = options.run ?? defaultRun;
  const warn = options.warn ?? (() => {});
  const now = options.now ?? (() => new Date());
  const setTimer = options.setTimeoutFn ?? setTimeout;
  const clearTimer = options.clearTimeoutFn ?? clearTimeout;
  const autoStart = options.autoStart ?? true;
  const runId = options.runId ?? `${process.pid}-${now().getTime()}`;

  const capped = new Set();
  let discovered = -1;
  let stopped = false;
  let timer;

  const record = (entry) => {
    if (!logPath) return;
    try {
      mkdirSync(dirname(logPath), { recursive: true });
      appendFileSync(logPath, `${JSON.stringify({ ts: now().toISOString(), run: runId, ...entry })}\n`);
    } catch {
    }
  };

  const discover = () => {
    const args = ["ps", "--quiet", "--filter", `network=${network}`, "--filter", `name=${CONTAINER_NAME_FILTER}`, "--format", "{{.ID}}"];
    return docker(run, args)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  };

  const capOne = (id) => {
    const raw = docker(run, ["inspect", "--format", "{{.HostConfig.Memory}}", id]).trim();
    const current = Number(raw);
    if (!Number.isFinite(current)) throw new Error(`unreadable memory limit '${raw}' on ${id}`);
    if (current > 0 && current <= memoryBytes) {
      capped.add(id);
      record({ event: "cap-present", container: id, memory: current, target: memoryBytes });
      return;
    }
    docker(run, ["update", "--memory", memory, "--memory-swap", memory, id]);
    capped.add(id);
    record({ event: "cap-applied", container: id, memory: current, target: memoryBytes });
  };

  const sample = (ids) => {
    const samples = parseStatsLines(docker(run, ["stats", "--no-stream", "--format", STATS_FORMAT, ...ids]));
    for (const sampleLine of samples) record({ event: "stats", ...sampleLine });
    if (samples.length === 0) record({ event: "stats-unparsed", containers: ids.length });
  };

  const tick = () => {
    let ids;
    try {
      ids = discover();
    } catch (error) {
      record({ event: "discover-failed", error: message(error) });
      warn(`vmguard: cannot list sandbox containers (${message(error)})`);
      return false;
    }
    if (ids.length !== discovered) {
      record({ event: "discover", containers: ids.length, ids });
      discovered = ids.length;
    }
    if (ids.length === 0) return false;
    for (const id of ids) {
      if (capped.has(id)) continue;
      try {
        capOne(id);
      } catch (error) {
        record({ event: "cap-failed", container: id, error: message(error) });
        warn(`vmguard: could not cap ${id} at ${memory} (${message(error)}) — retrying`);
      }
    }
    try {
      sample(ids);
    } catch (error) {
      record({ event: "stats-failed", error: message(error) });
      warn(`vmguard: docker stats failed (${message(error)})`);
    }
    return ids.every((id) => capped.has(id));
  };

  const schedule = (delay) => {
    if (stopped) return;
    timer = setTimer(() => {
      timer = undefined;
      schedule(tick() ? intervalMs : retryMs);
    }, delay);
  };

  const stop = () => {
    stopped = true;
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    record({ event: "stopped", containers: capped.size });
  };

  if (autoStart) schedule(0);

  return { stop, tick, runId, logPath, cappedContainers: () => [...capped] };
}
