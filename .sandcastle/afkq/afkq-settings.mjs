import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const DEPENDENCY_SURFACE_REL = ".github/scripts/dependency-surface.json";

export function dependencySurfacePaths(tree) {
  assert(typeof tree === "string" && tree !== "", `dependencySurfacePaths' tree is ${JSON.stringify(tree)}; the surface is ${DEPENDENCY_SURFACE_REL} under the repo root`);
  const parsed = JSON.parse(readFileSync(join(tree, DEPENDENCY_SURFACE_REL), "utf8"));
  const entries = parsed?.paths;
  if (!Array.isArray(entries) || entries.length === 0) throw new Error(`${DEPENDENCY_SURFACE_REL} declares no paths`);
  assert(entries.every((e) => typeof e === "string" || typeof e?.path === "string"), `dependencySurfacePaths read ${entries.length} surface entries and some names no path; the gate would skip a surface it cannot name`);
  return [...new Set(entries.map((e) => String(typeof e === "string" ? e : e?.path).trim().replace(/^\.\//, "").replace(/\/+$/, "")))];
}

export const DEPENDENCY_LOCKFILES = ["package-lock.json"];

export const DEFAULT_MAX_TICKETS = 0;

export const DEFAULT_MAX_MINUTES = 720;

export const P3_WORST_CASE_RUNS = 1;

export const P4_WORST_CASE_RUNS = 2;

export function lastAssistantError(sessionLines) {
  assert(Array.isArray(sessionLines), `lastAssistantError' sessionLines is ${typeof sessionLines}; finalTurnError hands it the host session file split on newlines`);
  assert(sessionLines.every((line) => typeof line === "string"), `lastAssistantError was handed ${typeof sessionLines[0]} among the session lines; JSON.parse of a non-string is the parse error it skips, and every skipped line hides the turn`);
  for (let i = sessionLines.length - 1; i >= 0; i--) {
    let entry;
    try {
      entry = JSON.parse(sessionLines[i]);
    } catch {
      continue;
    }
    if (entry?.type === "message" && entry.message?.role === "assistant") {
      return entry.message.stopReason === "error" ? entry.message.errorMessage ?? "unknown" : null;
    }
  }
  return null;
}

export async function finalTurnError(agent, repoRoot, runResult) {
  assert(typeof repoRoot === "string" && repoRoot !== "", `finalTurnError' repoRoot is ${JSON.stringify(repoRoot)}; the agent reads its host session under that root`);
  assert(runResult?.iterations === undefined || Array.isArray(runResult.iterations), `finalTurnError' runResult.iterations is ${typeof runResult?.iterations}; a session runner returns the iterations it ran`);
  try {
    const lastIteration = runResult?.iterations?.[runResult.iterations.length - 1];
    const rawSession = lastIteration?.sessionId
      ? await agent?.sessionStorage?.readHostSession?.(repoRoot, lastIteration.sessionId)
      : undefined;
    if (!rawSession) return null;
    return lastAssistantError(String(rawSession).trimEnd().split("\n"));
  } catch {
    return null;
  }
}

export function parseCountSetting(raw) {
  assert(raw === undefined || raw === null || typeof raw === "string", `parseCountSetting' raw is ${typeof raw}; callers hand it process.env.AFK_MAX_TICKETS and AFK_MAX_MINUTES, so it is the knob's text or unset`);
  const s = String(raw ?? "").trim();
  if (s === "") return { value: null, invalid: false };
  const parsed = /^\d+$/.test(s) ? { value: Number.parseInt(s, 10), invalid: false } : { value: null, invalid: true, raw: s };
  assert(parsed.invalid === false || parsed.value === null, `parseCountSetting marked "${s}" invalid and still handed the limit ${parsed.value}; maxTicketsSetting would run the operator's typo as a ticket count`);
  return parsed;
}

export function maxTicketsSetting(raw) {
  assert(raw === undefined || raw === null || typeof raw === "string", `maxTicketsSetting' raw is ${typeof raw}; the loop hands it process.env.AFK_MAX_TICKETS, so it is the knob's text or unset`);
  const parsed = parseCountSetting(raw);
  if (parsed.invalid) {
    const warning = `AFK queue: AFK_MAX_TICKETS=${parsed.raw} is not a non-negative integer — treating this invocation as unlimited`;
    assert(warning.includes(parsed.raw), `maxTicketsSetting refused the knob "${parsed.raw}" and the warning does not name it; this line is what tells the operator which knob to correct`);
    return { value: DEFAULT_MAX_TICKETS, warning };
  }
  return { value: parsed.value ?? DEFAULT_MAX_TICKETS, warning: null };
}

export function maxMinutesSetting(raw) {
  assert(raw === undefined || raw === null || typeof raw === "string", `maxMinutesSetting' raw is ${typeof raw}; the loop hands it process.env.AFK_MAX_MINUTES, so it is the knob's text or unset`);
  const parsed = parseCountSetting(raw);
  if (parsed.invalid) {
    const warning = `AFK queue: AFK_MAX_MINUTES=${parsed.raw} is not a non-negative integer — using the default ${DEFAULT_MAX_MINUTES} minutes`;
    assert(warning.includes(parsed.raw), `maxMinutesSetting refused the knob "${parsed.raw}" and the warning does not name it; this line is what tells the operator which knob to correct`);
    return { value: DEFAULT_MAX_MINUTES, warning };
  }
  return { value: parsed.value ?? DEFAULT_MAX_MINUTES, warning: null };
}

export function humanOnlySetting(raw) {
  assert(raw === undefined || typeof raw === "string", `humanOnlySetting' raw is ${typeof raw}; every caller hands it process.env.AFK_HUMAN_ONLY, so it is the knob's text or unset`);
  const s = String(raw ?? "").trim();
  if (s === "" || s === "0") return { on: false, warning: null };
  if (s === "1") return { on: true, warning: null };
  const warning = `AFK queue: AFK_HUMAN_ONLY=${s} is not 0 or 1 — human-only rules are OFF for this invocation`;
  assert(warning.includes(s), `humanOnlySetting refused the knob "${s}" and the warning does not name it; this line is what tells the operator which knob to correct`);
  return { on: false, warning };
}

export function humanOnlyLine(on) {
  assert(typeof on === "boolean", `humanOnlyLine' on is ${typeof on}; nightState builds humanOnly as a boolean and afkqueue.mjs writes this line at the head of the night`);
  const line = `human-only: ${on ? "ON" : "OFF"}`;
  assert(line.includes(on ? "ON" : "OFF"), `humanOnlyLine printed "${line}" for on=${on}; the night report's header prints this line as the human-only state`);
  return line;
}

export function boundaryFloorSecs({ wholeTreeSecs, shapeSecs = 0, deepSecs = 0 }) {
  assert(Number.isFinite(wholeTreeSecs) && wholeTreeSecs >= 0, `boundaryFloorSecs' wholeTreeSecs is ${wholeTreeSecs}; the caller passes the worst host whole-tree run or the gate's own bound, so it is a finite duration`);
  assert(Number.isFinite(shapeSecs) && shapeSecs >= 0 && Number.isFinite(deepSecs) && deepSecs >= 0, `boundaryFloorSecs' shapeSecs=${shapeSecs} deepSecs=${deepSecs}; both are gate timeouts and a negative one would shrink the floor below the work it guards`);
  const p3Secs = shapeSecs + P3_WORST_CASE_RUNS * wholeTreeSecs + deepSecs;
  const p4Secs = P4_WORST_CASE_RUNS * wholeTreeSecs;
  return {
    secs: p3Secs + p4Secs,
    p3Secs,
    p4Secs,
    wholeTreeSecs,
    shapeSecs,
    deepSecs,
    arithmetic:
      `P3 ${p3Secs}s (shape gate ${shapeSecs}s + whole-tree gate ${P3_WORST_CASE_RUNS}×${wholeTreeSecs}s + deep gate ${deepSecs}s) + ` +
      `P4 ${p4Secs}s (${P4_WORST_CASE_RUNS} whole-tree runs × ${wholeTreeSecs}s — a rebase attempt that loses the race, then the reconcile fallback)`,
  };
}

export function candidateWholeTreeMeasurement(record) {
  assert(record === undefined || typeof record === "object", `candidateWholeTreeMeasurement' record is ${typeof record}; floorMeasurements hands it candidate.record, the landing candidate's host-run record`);
  assert(record?.durations === undefined || typeof record.durations === "object", `candidateWholeTreeMeasurement read durations of ${typeof record?.durations}; the floor sorts on hostSecs inside it`);
  if (!record || record.skipped || !record.durations || record.host?.reused) return null;
  const secs = record.durations.hostSecs;
  if (!Number.isFinite(secs) || secs < 0) return null;
  return { secs, source: "the landing candidate's fresh host run" };
}
