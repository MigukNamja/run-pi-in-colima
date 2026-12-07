import { REPAIR_BUDGET, repairSessionsLeft } from "./afkparked-lib.mjs";
import { forbiddenWorkWarning, refusalAttributionText, refusalBlame } from "./afkblame.mjs";
import { fileOrUpdateMergeBlockedBug } from "./afkmergebug.mjs";
import { hasRepairText, refusalCarry } from "./afkq/afkq-prompt.mjs";
import { earlyRefusalOutcome, noteStrand, strandBase } from "./afkparkflow.mjs";
import { endOfRunSync, gateStaging, mergeBlockedLabel, sessionBoundary, STAGING_BRANCH } from "./afksync.mjs";
import { crashRefusal, refusalKind } from "./afkq/afkq-summary.mjs";

export const MAX_CONSECUTIVE_FAILURES = 3;
const MAX_CONSECUTIVE_REFUSALS = 3;

export function progressReset(state) {
  state.strand = null;
  state.repairSessions = 0;
  state.repairFailures = 0;
  state.consecutiveParks = 0;
  state.consecutiveFailures = 0;
  state.consecutiveRefusals = 0;
  state.refusalStopReason = null;
  state.retryAction = null;
  state.retryAttempts = 0;
  state.lastRejection = null;
  state.envStreak = null;
  state.lastWatchdog = null;
}

export function noProgressStop(state, why) {
  return {
    next: "stop",
    stopReason: `${MAX_CONSECUTIVE_FAILURES} sessions in a row made no progress — ${why}`,
    exitCode: 1,
  };
}

export function refusalStop(state) {
  if (state.consecutiveRefusals >= MAX_CONSECUTIVE_REFUSALS) {
    return { next: "stop", stopReason: state.refusalStopReason, exitCode: 1 };
  }
  if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    return noProgressStop(state, "the boundary cannot land the work");
  }
  return null;
}

async function cleanupRefusedOutcome({ action, mode, state, summary, syncArgs, errOut, cleanup, detail, startTip, watchdog, turn }) {
  const refusal = { kind: refusalKind(cleanup), detail: cleanup.detail ?? cleanup.kind, rejected: detail, watchdog };
  state.lastRefusal = refusal;
  const base = mode === "ticket" ? strandBase(state, startTip) : startTip;
  if (mode === "ticket") noteStrand(state, action.pick?.issue?.number, base, errOut);
  const early = await earlyRefusalOutcome({ turn, state, summary, refusal, budgetSpent: !repairSessionsLeft(state.repairSessions), file: fileOrUpdateMergeBlockedBug });
  if (early) return early;
  const blame = refusalBlame({ root: syncArgs.repoRoot, startTip: base, refusal });
  if (blame.own.length > 0) errOut.write(forbiddenWorkWarning(blame.own));
  if (blame.verdict === "inherited") {
    errOut.write(`AFK queue: ${refusalAttributionText(refusal.kind, blame)}\n`);
    return { next: "unlanded" };
  }
  summary.failed++;
  if (blame.verdict === "own") {
    state.consecutiveFailures++;
    state.consecutiveRefusals++;
    state.pendingAbsorb = false;
    state.retryAttempts = 0;
    state.refusalStopReason = refusalAttributionText(refusal.kind, blame);
    return refusalStop(state) ?? { next: "continue" };
  }
  const stop = refusalAttributionText(refusal.kind, blame);
  errOut.write(`AFK queue: ${stop}\n`);
  return { next: "stop", stopReason: stop, exitCode: 1 };
}

export async function landFailedSessionWork({ action, mode, state, summary, syncArgs, errOut, stopReason, detail, startTip, watchdog = null, turn }) {
  state.lastRefusal = crashRefusal(detail, watchdog);
  const cleanup = syncArgs.gateStaging ? await gateStaging({ ...syncArgs, deleteOnSuccess: false }) : await endOfRunSync({ ...syncArgs, deleteOnSuccess: false });
  if (cleanup.outcome === "refused") {
    if (mode !== "ticket") state.repairFailures++;
    return cleanupRefusedOutcome({ action, mode, state, summary, syncArgs, errOut, cleanup, detail, startTip, watchdog, turn });
  }
  if (workReachedBoundary(cleanup)) {
    summary.landed++;
    progressReset(state);
    errOut.write(`AFK queue: ${stopReason} — the work the session did commit landed anyway, so the queue moves on.\n`);
    return { next: "continue" };
  }
  return { next: "unlanded" };
}

export function workReachedBoundary(sync) {
  return sync.outcome === "synced" || sync.outcome === "staged" || sync.outcome === "conflict";
}

function syncedOutcome({ sync, mode, state, summary }) {
  if (mode === "absorb") summary.absorbed++;
  else if ((sync?.commits ?? 1) > 0) summary.landed++;
  progressReset(state);
  state.pendingAbsorb = false;
  return { next: "continue" };
}

function nothingToSyncOutcome({ mode, summary }) {
  if (mode !== "resync") summary.skipped++;
  return { next: "continue" };
}

function nonFfOutcome({ sync, mode, state, summary, errOut }) {
  if (mode !== "absorb" && !state.pendingAbsorb) {
    if (mode === "repair") state.repairFailures++;
    state.pendingAbsorb = true;
    errOut.write(
      `AFK queue: the boundary refused the fast-forward (the gated reconcile found a conflict) — the next session absorbs main into ${STAGING_BRANCH} (merge or rebase), then the boundary lands.\n`,
    );
    return { next: "continue" };
  }
  return refusedOutcome({ sync, mode, state, summary });
}

function repairOutcome({ sync, mode, state, errOut }) {
  if (mode !== "ticket") state.repairFailures++;
  state.repairSessions++;
  state.repairPending = true;
  errOut.write(
    `AFK queue: the boundary refused (${sync.kind ?? "unknown"}) — repair session ${state.repairSessions} of ${REPAIR_BUDGET} is bought for it this strand.\n`,
  );
  return { next: "continue" };
}

function refusedOutcome({ sync, mode, state, summary }) {
  if (mode !== "ticket") state.repairFailures++;
  summary.failed++;
  state.consecutiveFailures++;
  state.consecutiveRefusals++;
  state.pendingAbsorb = false;
  state.retryAttempts = 0;
  state.refusalStopReason = `sync refused (${sync.kind ?? "unknown"}) — this session's commits are safe on ${STAGING_BRANCH}; the repair guide is above`;
  return refusalStop(state) ?? { next: "continue" };
}

export async function applySyncOutcome({ sync, mode, state, summary, errOut, turn }) {
  if (workReachedBoundary(sync)) return syncedOutcome({ sync, mode, state, summary });
  if (sync.outcome === "nothing-to-sync") return nothingToSyncOutcome({ mode, summary });
  state.lastRefusal = { kind: sync.kind ?? "unknown", detail: sync.detail ?? sync.kind, ...refusalCarry(sync) };
  const early = await earlyRefusalOutcome({ turn, state, summary, refusal: state.lastRefusal, budgetSpent: !repairSessionsLeft(state.repairSessions), file: fileOrUpdateMergeBlockedBug });
  if (early) return early;
  if (sync.kind === "non-ff") return nonFfOutcome({ sync, mode, state, summary, errOut });
  if (repairBought({ sync, state, errOut })) return repairOutcome({ sync, mode, state, errOut });
  return refusedOutcome({ sync, mode, state, summary });
}

function repairBought({ sync, state, errOut }) {
  if (mergeBlockedLabel(sync.kind ?? "unknown") !== "ready-for-agent" || !repairSessionsLeft(state.repairSessions)) return false;
  if (hasRepairText(state.lastRefusal)) return true;
  errOut.write(`AFK queue: the boundary refused (${state.lastRefusal.kind}) with no repair text — a repair session would run blind, so none is bought.\n`);
  return false;
}

export function boundaryAfterSession(syncArgs) {
  return sessionBoundary({ ...syncArgs, deleteOnSuccess: true });
}
