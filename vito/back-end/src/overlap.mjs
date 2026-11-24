import { readdirSync } from "node:fs";
import { readRunRecordOr, validRunId } from "./runs.mjs";

const IN_FLIGHT = ["running", "waiting", "review"];
const PATH_TOKEN = /[\w.-]+(?:\/[\w.-]*)+|[\w-]+\.[a-z][a-z0-9]{0,5}\b/gi;

export function taskPaths(task) {
  const found = String(task).match(PATH_TOKEN) ?? [];
  return [...new Set(found.map((p) => p.replace(/^\.\//, "").replace(/\/$/, "")))];
}

function overlaps(a, b) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function overlapWarnings(runsDir, task, { excludeId = null } = {}) {
  const mine = taskPaths(task);
  if (mine.length === 0) return [];
  const warnings = [];
  let ids = [];
  try { ids = readdirSync(runsDir); } catch {}
  for (const id of ids) {
    const record = id === excludeId || !validRunId(id) ? null : readRunRecordOr(runsDir, id);
    if (record === null || !IN_FLIGHT.includes(record.status)) continue;
    const theirs = taskPaths(record.task);
    const shared = mine.filter((p) => theirs.some((q) => overlaps(p, q)));
    if (shared.length > 0) warnings.push({ runId: id, paths: shared, message: `run ${id} is in flight and likely touches the same paths: ${shared.join(", ")}` });
  }
  return warnings;
}
