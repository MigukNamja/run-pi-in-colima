import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

export const CONTAINER_MEMORY = "6g";
export const CONTAINER_MEMORY_BYTES = 6 * 1024 ** 3;
export const CONTAINER_NAME_FILTER = "sandcastle-";
export const SAMPLE_INTERVAL_MS = 10_000;
export const CAP_RETRY_MS = 2_000;
export const STATS_FORMAT = "{{.ID}}|{{.Name}}|{{.MemUsage}}|{{.MemPerc}}|{{.CPUPerc}}|{{.PIDs}}";

export function defaultRun(args) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string"), `defaultRun hands ${JSON.stringify(args)} to spawnSync as the docker argv, and an argv that is not an array of strings stops spawnSync before docker ever runs`);
  const r = spawnSync("docker", args, { encoding: "utf8" });
  const result = {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error.message) : ""),
  };
  assert(!(r.error && result.status === 0), `defaultRun built a result out of a spawn that reported ${JSON.stringify(String(r.error && r.error.message))}, and a status of 0 beside that error tells docker() a command succeeded when docker never started`);
  return result;
}

export function message(error) {
  const why = error && error.message ? error.message : String(error);
  assert(typeof why === "string", `message hands ${JSON.stringify(why)} to vmguardFault as the reason a container fault is recorded, and a thrown value whose message is not text — a number, a Buffer, a nested object — comes back through that branch unchanged, so the guard's record carries a non-text error field and the verdict that reads it cannot say what failed`);
  assert(why.length > 0, `message hands vmguardFault an empty reason for a container fault, and an empty error field records a failure with no cause in it at all — the guard reports the run as dead and the operator has nothing to act on`);
  return why;
}

export function docker(run, args) {
  assert(typeof run === "function", `docker runs ${JSON.stringify(args)} through ${typeof run}, and a run that is not a function fails before any docker command is attempted`);
  assert(typeof args[0] === "string", `docker names its subcommand in a failure as ${JSON.stringify(args[0])}, and an argv whose first element is not text makes the error read "docker undefined failed"`);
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
  assert(samples.every((s) => s.container.length > 0), `parseStatsLines kept ${samples.length} sample(s) by dropping every line that carries no container id, and a sample with an empty container prints a measurement against nothing in the report`);
  assert(samples.every((s) => Object.values(s).every((v) => typeof v === "string")), `parseStatsLines rendered ${samples.length} sample(s) whose fields a caller reads as text, and a field that is not a string reaches the report as NaN`);
  return samples;
}
