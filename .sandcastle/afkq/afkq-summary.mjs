import { pickState } from "../afkpick.mjs";

export function parseNonNegative(v, fallback) {
  const s = String(v ?? "").trim();
  return /^\d+$/.test(s) ? Number.parseInt(s, 10) : fallback;
}

export function escalatedPiece(summary) {
  return summary.escalated > 0 ? ` · escalated ${summary.escalated}` : "";
}

export function summaryLine(summary, stopReason, strandedPiece = "", phasesPieceText = "") {
  return `AFK queue summary — landed ${summary.landed} · skipped ${summary.skipped} · absorbed ${summary.absorbed} · failed ${summary.failed}${escalatedPiece(summary)}${strandedPiece}${phasesPieceText} · stop: ${stopReason}`;
}

export function sessionCountText(n, label) {
  return `${n} ${label}${n === 1 ? "" : "s"}`;
}

export function sessionsPiece(sessions) {
  return [["ticket", "ticket session"], ["repair", "repair session"], ["absorb", "absorb session"]]
    .filter(([key]) => sessions[key] > 0)
    .map(([key, label]) => sessionCountText(sessions[key], label))
    .join(" + ");
}

export function phasesPiece(night) {
  const bits = [];
  if (night.candidate?.skippedForFloor) bits.push("candidate skipped — the boundary floor reserve");
  const ran = sessionsPiece(night.sessions);
  if (ran) bits.push(ran);
  if (night.p2Stop) bits.push(`tickets ${night.p2Stop}`);
  return bits.length > 0 ? ` · ${bits.join(" · ")}` : "";
}

export function hostOnlyRefusal(kind) {
  return ["capability", "capture"].includes(kind ?? "unknown");
}

export function crashRefusal(detail, watchdog = null) {
  return { kind: "unknown", detail, watchdog };
}

export function refusalKind(refusal) {
  return refusal?.kind ?? "unknown";
}

export function loopState(startedAt) {
  return {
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
}

const COUNTER_FIELDS = ["consecutiveFailures", "consecutiveRefusals", "repairFailures", "refusalStopReason", "retryAttempts", "pendingAbsorb"];

export function settled() {
  return { repairFailures: 0, strand: null, lastRefusal: null, repairSessions: 0, repairPending: false, repairBugNumber: null, resyncPending: false, pendingAbsorb: false, absorbUsed: false, retryAction: null, retryAttempts: 0, lastRejection: null, consecutiveFailures: 0, consecutiveRefusals: 0, refusalStopReason: null };
}

export function counters(state) {
  return Object.fromEntries(COUNTER_FIELDS.map((k) => [k, state[k]]));
}
