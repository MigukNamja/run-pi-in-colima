import { readFileSync } from "node:fs";
import { join } from "node:path";

export const DEPENDENCY_SURFACE_REL = ".github/scripts/dependency-surface.json";

export function dependencySurfacePaths(tree) {
  const parsed = JSON.parse(readFileSync(join(tree, DEPENDENCY_SURFACE_REL), "utf8"));
  const entries = parsed?.paths;
  if (!Array.isArray(entries) || entries.length === 0) throw new Error(`${DEPENDENCY_SURFACE_REL} declares no paths`);
  return [...new Set(entries.map((e) => String(typeof e === "string" ? e : e?.path).trim().replace(/^\.\//, "").replace(/\/+$/, "")))];
}

export const DEPENDENCY_LOCKFILES = ["package-lock.json", "vito/front-end/package-lock.json"];

export const DEFAULT_MAX_TICKETS = 0;

export const DEFAULT_MAX_MINUTES = 720;

export const P3_WORST_CASE_RUNS = 1;

export const P4_WORST_CASE_RUNS = 2;

export function lastAssistantError(sessionLines) {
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
  const s = String(raw ?? "").trim();
  if (s === "") return { value: null, invalid: false };
  return /^\d+$/.test(s) ? { value: Number.parseInt(s, 10), invalid: false } : { value: null, invalid: true, raw: s };
}

export function maxTicketsSetting(raw) {
  const parsed = parseCountSetting(raw);
  if (parsed.invalid) {
    return {
      value: DEFAULT_MAX_TICKETS,
      warning: `AFK queue: AFK_MAX_TICKETS=${parsed.raw} is not a non-negative integer — treating this invocation as unlimited`,
    };
  }
  return { value: parsed.value ?? DEFAULT_MAX_TICKETS, warning: null };
}

export function maxMinutesSetting(raw) {
  const parsed = parseCountSetting(raw);
  if (parsed.invalid) {
    return {
      value: DEFAULT_MAX_MINUTES,
      warning: `AFK queue: AFK_MAX_MINUTES=${parsed.raw} is not a non-negative integer — using the default ${DEFAULT_MAX_MINUTES} minutes`,
    };
  }
  return { value: parsed.value ?? DEFAULT_MAX_MINUTES, warning: null };
}

export function humanOnlySetting(raw) {
  const s = String(raw ?? "").trim();
  if (s === "" || s === "0") return { on: false, warning: null };
  if (s === "1") return { on: true, warning: null };
  return { on: false, warning: `AFK queue: AFK_HUMAN_ONLY=${s} is not 0 or 1 — human-only rules are OFF for this invocation` };
}

export function humanOnlyLine(on) {
  return `human-only: ${on ? "ON" : "OFF"}`;
}

export function boundaryFloorSecs({ wholeTreeSecs, shapeSecs = 0, deepSecs = 0 }) {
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
  if (!record || record.skipped || !record.durations || record.host?.reused) return null;
  const secs = record.durations.hostSecs;
  if (!Number.isFinite(secs) || secs < 0) return null;
  return { secs, source: "the landing candidate's fresh host run" };
}
