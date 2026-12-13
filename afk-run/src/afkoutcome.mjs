import assert from "node:assert/strict";
import { REPAIR_BUDGET, repairSessionsLeft } from "./afkparked-lib.mjs";
import { forbiddenWorkWarning, refusalAttributionText, refusalBlame } from "./afkblame.mjs";
import { fileOrUpdateMergeBlockedBug } from "./afkmergebug.mjs";
import { hasRepairText, refusalCarry } from "./afkq/afkq-prompt.mjs";
import { earlyRefusalOutcome, noteStrand, strandBase } from "./afkparkflow.mjs";
import { endOfRunSync, gateStaging, mergeBlockedLabel, sessionBoundary, STAGING_BRANCH } from "./afksync.mjs";
import { crashRefusal, refusalKind } from "./afkq/afkq-summary.mjs";

export const MAX_CONSECUTIVE_FAILURES = 3;
const MAX_CONSECUTIVE_REFUSALS = 3;
const SYNC_OUTCOMES = ["synced", "staged", "conflict", "refused", "nothing-to-sync"];

export function progressReset(state) {
  assert(state === null || state === undefined || typeof state === "object", `progressReset clears the night's counters after work landed, handed ${typeof state}, and a state that is not a record leaves the streaks in place, so the next session stops on failures the landing already cleared`);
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
  assert([state.repairSessions, state.repairFailures, state.consecutiveParks, state.consecutiveFailures, state.consecutiveRefusals, state.retryAttempts].every((n) => n === 0), `progressReset leaves the night's counters at zero once the work landed, and a counter left running stops the next session on failures that landing already cleared`);
  assert([state.strand, state.refusalStopReason, state.retryAction, state.lastRejection, state.envStreak, state.lastWatchdog].every((v) => v === null), `progressReset leaves the night's records clear once the work landed, and a stale refusal or rejection there is read as this session's own`);
}

export function noProgressStop(state, why) {
  assert(typeof why === "string" && why.length > 0, `noProgressStop stops the night on ${JSON.stringify(why)} as the reason no work landed, and a blank reason tells the operator the night stopped for no stated cause`);
  const stop = {
    next: "stop",
    stopReason: `${MAX_CONSECUTIVE_FAILURES} sessions in a row made no progress — ${why}`,
    exitCode: 1,
  };
  assert(stop.stopReason.endsWith(why), `noProgressStop stops the night on the reason ${why}, and a stop line that does not end in it tells the operator the night stopped for no stated cause`);
  return stop;
}

export function refusalStop(state) {
  assert(Number.isInteger(state.consecutiveRefusals) && Number.isInteger(state.consecutiveFailures), `refusalStop weighs ${JSON.stringify(state.consecutiveRefusals)} refusals and ${JSON.stringify(state.consecutiveFailures)} failures against the night's budgets, and a counter that is not a number never crosses one`);
  assert(state.refusalStopReason === null || state.refusalStopReason === undefined || typeof state.refusalStopReason === "string", `refusalStop stops the night on ${JSON.stringify(state.refusalStopReason)}, and a reason that is not text leaves the operator with no reason at all`);
  if (state.consecutiveRefusals >= MAX_CONSECUTIVE_REFUSALS) {
    return { next: "stop", stopReason: state.refusalStopReason, exitCode: 1 };
  }
  if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    return noProgressStop(state, "the boundary cannot land the work");
  }
  return null;
}

async function cleanupRefusedOutcome({ action, mode, state, summary, syncArgs, errOut, cleanup, detail, startTip, watchdog, turn }) {
  assert(typeof syncArgs?.repoRoot === "string", `cleanupRefusedOutcome blames the session in ${JSON.stringify(syncArgs?.repoRoot)}, and a path that is not a repository answers no diff and every refusal reads inherited`);
  assert(typeof errOut?.write === "function", `cleanupRefusedOutcome tells the operator which session caused the refusal, and without a writer the night stops silently`);
  const refusal = { kind: refusalKind(cleanup), detail: cleanup.detail ?? cleanup.kind, rejected: detail, watchdog };
  state.lastRefusal = refusal;
  const base = mode === "ticket" ? strandBase(state, startTip) : startTip;
  if (mode === "ticket") {
    const issue = action.pick?.issue;
    noteStrand(state, issue?.number, base, errOut);
  }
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
  assert(typeof errOut?.write === "function", `landFailedSessionWork reports the boundary outcome on ${JSON.stringify(stopReason)}, and a writer that is not a writer drops the only line saying the session's work landed anyway`);
  assert(Number.isInteger(summary?.landed), `landFailedSessionWork counts the work that reached the boundary as ${JSON.stringify(summary?.landed)} landed, and a non-integer turns the night's tally into NaN`);
  if (workReachedBoundary(cleanup)) {
    summary.landed++;
    progressReset(state);
    errOut.write(`AFK queue: ${stopReason} — the work the session did commit landed anyway, so the queue moves on.\n`);
    return { next: "continue" };
  }
  return { next: "unlanded" };
}

export function workReachedBoundary(sync) {
  assert(sync === null || sync === undefined || typeof sync === "object", `workReachedBoundary reads the boundary's outcome ${JSON.stringify(sync?.outcome)} to decide whether the session's work landed anyway, and a result that is not a record counts as work that never landed`);
  const reached = sync.outcome === "synced" || sync.outcome === "staged" || sync.outcome === "conflict";
  assert(sync.outcome === null || sync.outcome === undefined || SYNC_OUTCOMES.includes(sync.outcome), `workReachedBoundary reads the boundary's outcome ${JSON.stringify(sync.outcome)}, which is one of the outcomes the boundary can answer, and an outcome outside that list reads as work that never landed, so the night stops on failures a landing already cleared`);
  return reached;
}

function syncedOutcome({ sync, mode, state, summary }) {
  assert(Number.isInteger(summary?.absorbed) && Number.isInteger(summary?.landed), `syncedOutcome tallies the boundary as ${JSON.stringify(summary?.absorbed)} absorbed and ${JSON.stringify(summary?.landed)} landed, and a non-integer counter reads a landing the night never had`);
  assert(Number.isInteger(sync?.commits) || sync?.commits === undefined, `syncedOutcome counts ${JSON.stringify(sync?.commits)} commits the boundary carried, and a non-integer there adds NaN to the night's landed tally`);
  if (mode === "absorb") summary.absorbed++;
  else if ((sync?.commits ?? 1) > 0) summary.landed++;
  progressReset(state);
  state.pendingAbsorb = false;
  return { next: "continue" };
}

function nothingToSyncOutcome({ mode, summary }) {
  assert(typeof mode === "string" && mode.length > 0, `nothingToSyncOutcome skips a session the queue ran as ${JSON.stringify(mode)}, and a blank mode counts a session that did nothing as skipped work`);
  assert(Number.isInteger(summary?.skipped), `nothingToSyncOutcome tallies ${JSON.stringify(summary?.skipped)} sessions the boundary had nothing for, and a non-integer turns the night's tally into NaN`);
  if (mode !== "resync") summary.skipped++;
  return { next: "continue" };
}

function nonFfOutcome({ sync, mode, state, summary, errOut }) {
  assert(Number.isInteger(state.repairFailures), `nonFfOutcome charges the boundary conflict to repair as ${JSON.stringify(state.repairFailures)}, and a counter that is not a number makes the repair budget NaN`);
  assert(typeof errOut?.write === "function", `nonFfOutcome tells the operator on ${JSON.stringify(sync?.kind)} that the next session absorbs main into the staging branch, and without a writer the session is sent to absorb a conflict it was never told about`);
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
  assert(Number.isInteger(state.repairSessions), `repairOutcome buys repair session ${state.repairSessions + 1} of ${REPAIR_BUDGET}, and a session count that is not a number buys a session the budget has no room for`);
  assert(typeof sync?.kind === "string" || sync?.kind === undefined, `repairOutcome tells the operator the boundary refused for ${JSON.stringify(sync?.kind)}, and a kind that is neither a string nor absent names no refusal`);
  if (mode !== "ticket") state.repairFailures++;
  state.repairSessions++;
  state.repairPending = true;
  errOut.write(
    `AFK queue: the boundary refused (${sync.kind ?? "unknown"}) — repair session ${state.repairSessions} of ${REPAIR_BUDGET} is bought for it this strand.\n`,
  );
  return { next: "continue" };
}

function refusedOutcome({ sync, mode, state, summary }) {
  assert(Number.isInteger(summary?.failed) && Number.isInteger(state.consecutiveFailures), `refusedOutcome charges the night with ${JSON.stringify(summary?.failed)} failed and ${JSON.stringify(state.consecutiveFailures)} consecutive failures, and a counter that is not a number never stops the night`);
  assert(typeof sync?.kind === "string" || sync?.kind === undefined, `refusedOutcome stops on a refusal the boundary called ${JSON.stringify(sync?.kind)}, and a kind that is neither a string nor absent names no refusal in the operator's stop reason`);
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
  assert(typeof sync?.outcome === "string", `applySyncOutcome decides what the night does from the boundary's outcome ${JSON.stringify(sync?.outcome)}, and an outcome it cannot read reads as a refusal and blames the session`);
  assert(state === null || state === undefined || typeof state === "object", `applySyncOutcome records the refusal and the streaks on ${JSON.stringify(state)}, and a night's state that is not a record loses every counter the stop decision reads`);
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
  assert(typeof errOut?.write === "function", `repairBought tells the operator on ${JSON.stringify(sync?.kind)} why no repair session was bought, and without a writer a refusal is answered with a session that runs blind`);
  assert(Number.isInteger(state.repairSessions) || state.repairSessions === undefined, `repairBought weighs the repair budget against ${JSON.stringify(state.repairSessions)} sessions already bought, and a count that is not a number buys a repair session the budget has no room for`);
  if (mergeBlockedLabel(sync.kind ?? "unknown") !== "ready-for-agent" || !repairSessionsLeft(state.repairSessions)) return false;
  if (hasRepairText(state.lastRefusal)) return true;
  errOut.write(`AFK queue: the boundary refused (${state.lastRefusal.kind}) with no repair text — a repair session would run blind, so none is bought.\n`);
  return false;
}

export function boundaryAfterSession(syncArgs) {
  assert(typeof syncArgs === "object" && syncArgs !== null, `boundaryAfterSession hands ${JSON.stringify(syncArgs)} to the boundary to land the session's work, and a bag that is not a record asks git to run in no repository`);
  assert(typeof syncArgs?.repoRoot === "string", `boundaryAfterSession lands the session in ${JSON.stringify(syncArgs?.repoRoot)}, and a path that is not a repository leaves the work stranded`);
  return sessionBoundary({ ...syncArgs, deleteOnSuccess: true });
}
