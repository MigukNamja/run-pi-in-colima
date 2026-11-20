import { repairSessionsLeft } from "../afkparked-lib.mjs";
import { findOpenMergeBlockedBugs, isAgentActionable } from "../afkbugbody.mjs";
import { refusalStop } from "../afkoutcome.mjs";
import { notePick, parkedTickets } from "../afkpick.mjs";
import { pickNext } from "./afkq-close.mjs";
import { settleLandedTicket } from "./afkq-closeticket.mjs";
import { humanOnlySetting } from "./afkq-settings.mjs";
import { settleUmbrella } from "./afkq-umbrella.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MS_PER_MINUTE, STOP_FILE } from "./afkq-constants.mjs";
import { floorStopAction } from "./afkq-phases-candidate.mjs";

export async function drainedQueueRepair({ state, gh, errOut }) {
  try {
    const bugs = await findOpenMergeBlockedBugs(gh);
    const actionable = bugs.find((b) => !state.tried.has(b.number) && isAgentActionable(b));
    if (!actionable) return null;
    state.tried.add(actionable.number);
    state.repairBugNumber = actionable.number;
    state.repairSessions++;
    errOut.write(`AFK queue: no next ticket, but merge-blocked bug #${actionable.number} is open — running ONE repair session for the stranded commits before ending.\n`);
    return actionable;
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked guard could not query the tracker (${e?.message ?? e}) — the invocation ends normally.\n`);
    return null;
  }
}

export function repairResumeAction(state) {
  if (!state.repairPending) return null;
  state.repairPending = false;
  state.repairBugNumber = null;
  state.retryAttempts = 0;
  return { mode: "repair", pick: null, repairBug: null };
}

export function retryAction(state) {
  if (!state.retryAction) return null;
  const a = state.retryAction;
  state.retryAction = null;
  return a;
}

export function resyncAction(state) {
  if (!state.resyncPending) return null;
  state.resyncPending = false;
  return { mode: "resync", pick: null, repairBug: null };
}

export function absorbAction(state) {
  if (!state.pendingAbsorb) return null;
  if (state.absorbUsed) {
    state.pendingAbsorb = false;
    state.retryAttempts = 0;
    state.consecutiveFailures++;
    state.consecutiveRefusals++;
    state.refusalStopReason = "absorb failed — the staging branch still refuses to fast-forward; the repair guide is above";
    const stopped = refusalStop(state);
    return stopped ? { mode: "stop", stopReason: stopped.stopReason, exitCode: stopped.exitCode } : null;
  }
  state.absorbUsed = true;
  return { mode: "absorb", pick: null, repairBug: null };
}

export function ticketBudgetAction(state, maxTickets) {
  if (maxTickets > 0 && state.tickets >= maxTickets) {
    return { mode: "stop", stopReason: `AFK_MAX_TICKETS reached (${state.tickets} ticket session${state.tickets === 1 ? "" : "s"} this invocation)`, exitCode: 0 };
  }
  return null;
}

export async function pickOrStop({ gh, root, state, summary, errOut }) {
  try {
    const parked = parkedTickets(root, state, errOut);
    const skipped = new Map();
    const humanOnly = humanOnlySetting(process.env.AFK_HUMAN_ONLY).on;
    const pick = await pickNext(gh, { humanOnly, errOut, repoRoot: root, tried: state.tried, landed: state.landed, staged: state.staged, parked, skipped, onLanded: summary ? (n) => settleLandedTicket({ gh, root, state, summary, errOut, n }) : null, onUmbrella: summary ? (issue) => settleUmbrella({ gh, root, state, summary, errOut, issue }) : null });
    notePick(state, pick, skipped, errOut);
    return { pick };
  } catch (e) {
    errOut.write(`AFK queue: the pick failed — ${e?.message ?? e}\n`);
    return { action: { mode: "stop", stopReason: "queue query failed", exitCode: 1 } };
  }
}

export async function drainedQueueAction({ state, gh, pick, errOut }) {
  if (state.consecutiveRefusals > 0) return { mode: "stop", stopReason: state.refusalStopReason, exitCode: 1 };
  const repairBug = repairSessionsLeft(state.repairSessions) ? await drainedQueueRepair({ state, gh, errOut }) : null;
  if (repairBug) return { mode: "repair", pick: null, repairBug };
  return { mode: "stop", stopReason: pick.reason, exitCode: 0 };
}

export function wallClockAction(state, maxMinutes, now) {
  if (maxMinutes <= 0) return null;
  if (now() - state.startedAt < maxMinutes * MS_PER_MINUTE) return null;
  return { mode: "stop", stopReason: `AFK_MAX_MINUTES budget reached (${maxMinutes} min this invocation)`, exitCode: 0, stopKind: "deadline" };
}

export const stopFilePresent = (root) => existsSync(join(root, STOP_FILE));

export function stopFileAction(root) {
  if (!stopFilePresent(root)) return null;
  return { mode: "stop", stopReason: `stop file ${STOP_FILE} present`, exitCode: 0, stopKind: "stopfile" };
}

export function earlyAction({ state, maxTickets, maxMinutes, floor, now, root }) {
  const budget = wallClockAction(state, maxMinutes, now);
  if (budget) return budget;
  const floorStop = floorStopAction({ state, maxMinutes, floor, now });
  if (floorStop) return resyncAction(state) ?? floorStop;
  return retryAction(state) ?? resyncAction(state) ?? repairResumeAction(state) ?? absorbAction(state) ?? stopFileAction(root) ?? ticketBudgetAction(state, maxTickets);
}

export async function nextAction({ state, maxTickets, maxMinutes, floor, now, gh, root, errOut, summary = null, beforePick = null }) {
  const early = earlyAction({ state, maxTickets, maxMinutes, floor, now, root });
  if (early) return early;
  const absorbEarly = beforePick?.();
  if (absorbEarly) return absorbEarly;
  const { pick, action } = await pickOrStop({ gh, root, state, summary, errOut });
  if (action) return action;
  if (pick.picked) {
    state.tried.add(pick.issue.number);
    state.tickets++;
    return { mode: "ticket", pick, repairBug: null };
  }
  return drainedQueueAction({ state, gh, pick, errOut });
}
