import assert from "node:assert/strict";
import { pickState } from "../afkpick.mjs";

const COUNTER_FIELDS = ["consecutiveFailures", "consecutiveRefusals", "repairFailures", "refusalStopReason", "retryAttempts", "pendingAbsorb"];

const SESSION_KINDS = [
  ["ticket", "ticket session"],
  ["repair", "repair session"],
  ["absorb", "absorb session"],
];

export function parseNonNegative(v, fallback) {
  assert(v === undefined || typeof v === "string" || typeof v === "number", `parseNonNegative reads the launcher's ${JSON.stringify(v)} as a whole number of minutes; it arrives from the environment or a numeric default, never as an object`);
  const s = String(v ?? "").trim();
  const n = /^\d+$/.test(s) ? Number.parseInt(s, 10) : fallback;
  assert(n === fallback || n >= 0, `parseNonNegative parsed ${JSON.stringify(v)} to ${n}; the digits it accepts are unsigned, so a negative here means the setting was read wrong`);
  return n;
}

export function escalatedPiece(summary) {
  assert(typeof summary === "object" && summary !== null, `escalatedPiece reads the escalation count off the run's summary, which arrived as ${typeof summary}; the escalation is set on it when the first ticket is escalated`);
  const piece = summary.escalated > 0 ? ` · escalated ${summary.escalated}` : "";
  assert(piece === "" || piece.startsWith(" · "), `escalatedPiece appended ${JSON.stringify(piece)} to the AFK summary line, and a piece that does not open with the separator runs the counters together`);
  return piece;
}

export function summaryLine(summary, stopReason, strandedPiece = "", phasesPieceText = "") {
  assert(Number.isInteger(summary?.landed) && Number.isInteger(summary?.failed), `the summary line counts ${JSON.stringify(summary?.landed)} landed against ${JSON.stringify(summary?.failed)} failed, both the run's own counters`);
  assert(typeof stopReason === "string", `the summary line ends on the stop reason ${JSON.stringify(stopReason)}, which the run always names when it decides to stop`);
  return `AFK queue summary — landed ${summary.landed} · skipped ${summary.skipped} · absorbed ${summary.absorbed} · failed ${summary.failed}${escalatedPiece(summary)}${strandedPiece}${phasesPieceText} · stop: ${stopReason}`;
}

export function sessionCountText(n, label) {
  assert(Number.isInteger(n) && n >= 0, `sessionCountText prints ${JSON.stringify(n)} sessions, and the run counts every kind of session from zero`);
  assert(typeof label === "string" && label.length > 0, `sessionCountText pluralises ${JSON.stringify(n)} of ${JSON.stringify(label)}; every kind of session the summary names carries its own label`);
  return `${n} ${label}${n === 1 ? "" : "s"}`;
}

export function sessionsPiece(sessions) {
  assert(typeof sessions === "object" && sessions !== null, `sessionsPiece reads the session counts off ${JSON.stringify(sessions)}; the night record carries them as ticket, repair and absorb`);
  const pieces = SESSION_KINDS.filter(([key]) => sessions[key] > 0).map(([key, label]) => sessionCountText(sessions[key], label));
  assert(pieces.every((p) => p.length > 0), `sessionsPiece joined ${JSON.stringify(pieces)}, and an empty piece would leave a stray " + " in the summary line`);
  return pieces.join(" + ");
}

export function phasesPiece(night) {
  assert(typeof night === "object" && night !== null, `phasesPiece reads the night's phase record, which arrived as ${JSON.stringify(night)}`);
  const bits = [];
  if (night.candidate?.skippedForFloor) bits.push("candidate skipped — the boundary floor reserve");
  const ran = sessionsPiece(night.sessions);
  if (ran) bits.push(ran);
  if (night.p2Stop) bits.push(`tickets ${night.p2Stop}`);
  const out = bits.length > 0 ? ` · ${bits.join(" · ")}` : "";
  assert(out === "" || out.startsWith(" · "), `phasesPiece appended ${JSON.stringify(out)} to the summary line, and a piece that does not open with the separator runs the phases into the counters`);
  return out;
}

export function hostOnlyRefusal(kind) {
  assert(kind === undefined || typeof kind === "string", `hostOnlyRefusal classifies the kind ${JSON.stringify(kind)} a refusal carries, and it arrives from the boundary or as nothing where the run recorded no refusal`);
  const hostOnly = ["capability", "capture"].includes(kind ?? "unknown");
  assert(typeof hostOnly === "boolean", `hostOnlyRefusal answers the queue's startup check yes or no about ${JSON.stringify(kind)}, and it answered ${typeof hostOnly}`);
  return hostOnly;
}

export function crashRefusal(detail, watchdog = null) {
  assert(typeof detail === "string", `the crash refusal records what the runner saw, which arrived as ${JSON.stringify(detail)}`);
  assert(watchdog === null || typeof watchdog === "object", `the crash refusal carries the watchdog's ${JSON.stringify(watchdog)}; a run that was never watched has none, one that was has the record`);
  return { kind: "unknown", detail, watchdog };
}

export function refusalKind(refusal) {
  assert(refusal === undefined || typeof refusal === "object", `refusalKind reads the kind off ${JSON.stringify(refusal)}; a refusal is a record or nothing`);
  const kind = refusal?.kind ?? "unknown";
  assert(typeof kind === "string" && kind.length > 0, `refusalKind read ${JSON.stringify(kind)} off the refusal; every kind the boundary classifies is a word, and a missing one reads as "unknown"`);
  return kind;
}

export function loopState(startedAt) {
  assert(typeof startedAt === "number" || startedAt instanceof Date, `loopState stamps the run's own start at ${JSON.stringify(startedAt)}, which the launcher hands as Date.now()`);
  const state = {
    startedAt,
    banners: { open: new Map(), detach: null },
    tried: new Set(),
    landed: new Set(),
    runLanded: new Set(),
    ...pickState(),
    tickets: 0,
    pendingAbsorb: false,
    absorbUsed: false,
    earlyAbsorbUsed: false,
    repairSessions: 0,
    probeRepairUsed: false,
    repairPending: false,
    repairBugNumber: null,
    boundaryVia: null,
    lastRefusal: null,
    repairFailures: 0,
    strand: null,
    consecutiveParks: 0,
    startupStop: null,
    retryAction: null,
    retryAttempts: 0,
    lastRejection: null,
    envStreak: null,
    lastWatchdog: null,
    resyncPending: false,
    consecutiveFailures: 0,
    consecutiveRefusals: 0,
    refusalStopReason: null,
  };
  assert(state.tried instanceof Set && state.banners.open instanceof Map, `loopState hands the queue its tried set and its open banners; the pick reads state.tried with .has() and the banner renderer reads the map, so either arriving as something else aborts a pick`);
  assert(COUNTER_FIELDS.every((k) => k in state), `loopState builds the queue's state and is missing one of ${JSON.stringify(COUNTER_FIELDS)}; settled() resets those counters by name, so a field it does not carry cannot be reset`);
  return state;
}

export function settled() {
  const patch = { repairFailures: 0, strand: null, lastRefusal: null, repairSessions: 0, repairPending: false, repairBugNumber: null, resyncPending: false, pendingAbsorb: false, absorbUsed: false, retryAction: null, retryAttempts: 0, lastRejection: null, consecutiveFailures: 0, consecutiveRefusals: 0, refusalStopReason: null };
  assert(COUNTER_FIELDS.every((k) => k in patch), `settled() is the strand's reset and one of ${JSON.stringify(COUNTER_FIELDS)} is missing, so the next strand resumes on the previous strand's counter`);
  assert(Object.values(patch).every((v) => v !== undefined), `settled() would write undefined over a live counter, and a counter the loop compares as a number becomes NaN the next time it is read`);
  return patch;
}

export function counters(state) {
  const out = Object.fromEntries(COUNTER_FIELDS.map((k) => [k, state[k]]));
  assert(Object.keys(out).every((k) => COUNTER_FIELDS.includes(k)), `counters snapshotted ${JSON.stringify(Object.keys(out))} off the state, and a key outside ${JSON.stringify(COUNTER_FIELDS)} would be rolled back onto a field the loop never reads`);
  assert(out.consecutiveFailures === state.consecutiveFailures, `counters carried the state's own consecutiveFailures (${JSON.stringify(out.consecutiveFailures)}) into the snapshot, so the early-absorb rollback restores what the loop actually counted`);
  return out;
}
