import { spawnSync } from "node:child_process";

export const CONTAINER_MEMORY = "4g";
export const CONTAINER_MEMORY_BYTES = 4 * 1024 ** 3;
export const CONTAINER_NAME_FILTER = "sandcastle-";
export const SAMPLE_INTERVAL_MS = 10_000;
export const CAP_RETRY_MS = 2_000;
export const STATS_FORMAT = "{{.ID}}|{{.Name}}|{{.MemUsage}}|{{.MemPerc}}|{{.CPUPerc}}|{{.PIDs}}";

export function defaultRun(args) {
  const r = spawnSync("docker", args, { encoding: "utf8" });
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error.message) : ""),
  };
}

export function message(error) {
  return error && error.message ? error.message : String(error);
}

export function docker(run, args) {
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
