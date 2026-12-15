import assert from "node:assert/strict";
import { repairSessionsLeft } from "../afkparked-lib.mjs";
import { findOpenMergeBlockedBugs, isAgentActionable } from "../afkbugbody.mjs";
import { refusalStop } from "../afkoutcome.mjs";
import { notePick, parkedTickets } from "../afkpick.mjs";
import { pickNext } from "./afkq-close.mjs";
import { settleLandedTicket } from "./afkq-closeticket.mjs";
import { settleUmbrella } from "./afkq-umbrella.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MS_PER_MINUTE, STOP_FILE } from "./afkq-constants.mjs";
import { floorStopAction } from "./afkq-phases-candidate.mjs";

export async function drainedQueueRepair({ state, gh, errOut }) {
  assert(typeof gh === "function", `drainedQueueRepair asks the tracker through ${JSON.stringify(typeof gh)} for the open merge-blocked bugs it has not tried yet`);
  assert(typeof state.tried.has === "function", `drainedQueueRepair remembers the bug numbers it ran a repair for in the ${typeof state.tried} set the night carries`);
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
  assert(typeof state === "object", `repairResumeAction reads the night's state as ${typeof state} to see whether a repair is still owed`);
  assert(state.repairPending === undefined || typeof state.repairPending === "boolean", `repairResumeAction read the pending repair as ${JSON.stringify(state.repairPending)}`);
  if (!state.repairPending) return null;
  state.repairPending = false;
  state.repairBugNumber = null;
  state.retryAttempts = 0;
  return { mode: "repair", pick: null, repairBug: null };
}

export function retryAction(state) {
  assert(typeof state === "object", `retryAction reads the night's state as ${typeof state} to see whether a session asked to be retried`);
  assert(state.retryAction === undefined || typeof state.retryAction === "object", `retryAction read the queued retry as ${JSON.stringify(state.retryAction)}`);
  if (!state.retryAction) return null;
  const a = state.retryAction;
  state.retryAction = null;
  return a;
}

export function resyncAction(state) {
  assert(typeof state === "object", `resyncAction reads the night's state as ${typeof state} to see whether the staging branch owes a resync`);
  assert(state.resyncPending === undefined || typeof state.resyncPending === "boolean", `resyncAction read the pending resync as ${JSON.stringify(state.resyncPending)}`);
  if (!state.resyncPending) return null;
  state.resyncPending = false;
  return { mode: "resync", pick: null, repairBug: null };
}

export function absorbAction(state) {
  assert(typeof state === "object", `absorbAction reads the night's state as ${typeof state} to decide whether the staging branch is absorbed`);
  assert(state.absorbUsed === undefined || typeof state.absorbUsed === "boolean", `absorbAction read the absorb as already spent: ${JSON.stringify(state.absorbUsed)}`);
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
  assert(typeof maxTickets === "number", `ticketBudgetAction stops the night at ${JSON.stringify(maxTickets)} ticket sessions, zero meaning no ceiling`);
  assert(typeof state.tickets === "number", `ticketBudgetAction counted ${JSON.stringify(state.tickets)} ticket sessions this invocation`);
  if (maxTickets > 0 && state.tickets >= maxTickets) {
    return { mode: "stop", stopReason: `AFK_MAX_TICKETS reached (${state.tickets} ticket session${state.tickets === 1 ? "" : "s"} this invocation)`, exitCode: 0 };
  }
  return null;
}

export async function pickOrStop({ gh, root, state, summary, errOut, humanOnly }) {
  assert(typeof root === "string", `pickOrStop picks the next ticket for the tree under ${JSON.stringify(root)}`);
  assert(typeof gh === "function", `pickOrStop asks the tracker through ${JSON.stringify(typeof gh)} which tickets are open`);
  assert(typeof humanOnly === "boolean", `pickOrStop picks under a human-only lock of ${JSON.stringify(humanOnly)}; the loop hands it the night's own lock so the pick and the launch line cannot disagree, and re-reading the environment here would let the two drift apart again`);
  try {
    const parked = parkedTickets(root, state, errOut);
    const skipped = new Map();
    const pick = await pickNext(gh, { humanOnly, errOut, repoRoot: root, tried: state.tried, landed: state.landed, staged: state.staged, parked, skipped, onLanded: summary ? (n) => settleLandedTicket({ gh, root, state, summary, errOut, n }) : null, onUmbrella: summary ? (issue) => settleUmbrella({ gh, root, state, summary, errOut, issue }) : null });
    notePick(state, pick, skipped, errOut);
    return { pick };
  } catch (e) {
    errOut.write(`AFK queue: the pick failed — ${e?.message ?? e}\n`);
    return { action: { mode: "stop", stopReason: "queue query failed", exitCode: 1 } };
  }
}

export async function drainedQueueAction({ state, gh, pick, errOut }) {
  assert(typeof pick === "object", `drainedQueueAction ends the invocation on the ${JSON.stringify(pick?.reason)} the pick came back with`);
  assert(typeof state.tried.has === "function", `drainedQueueAction spends the night's repair sessions off the ${typeof state.tried} set it records them in`);
  if (state.consecutiveRefusals > 0) return { mode: "stop", stopReason: state.refusalStopReason, exitCode: 1 };
  const repairBug = repairSessionsLeft(state.repairSessions) ? await drainedQueueRepair({ state, gh, errOut }) : null;
  if (repairBug) return { mode: "repair", pick: null, repairBug };
  return { mode: "stop", stopReason: pick.reason, exitCode: 0 };
}

export function wallClockAction(state, maxMinutes, now) {
  assert(typeof maxMinutes === "number", `wallClockAction stops the night after ${JSON.stringify(maxMinutes)} minutes, zero meaning no ceiling`);
  assert(typeof now === "function", `wallClockAction reads the clock as ${JSON.stringify(typeof now)} to see whether the budget is spent`);
  if (maxMinutes <= 0) return null;
  if (now() - state.startedAt < maxMinutes * MS_PER_MINUTE) return null;
  return { mode: "stop", stopReason: `AFK_MAX_MINUTES budget reached (${maxMinutes} min this invocation)`, exitCode: 0, stopKind: "deadline" };
}

export const stopFilePresent = (root) => {
  assert(typeof root === "string", `stopFilePresent looks for the ${STOP_FILE} stop file under ${JSON.stringify(root)}`);
  const present = existsSync(join(root, STOP_FILE));
  assert(typeof present === "boolean", `stopFilePresent read the ${STOP_FILE} file's presence as ${JSON.stringify(present)}`);
  return present;
};

export function stopFileAction(root) {
  assert(typeof root === "string", `stopFileAction reads the tree's stop file out of ${JSON.stringify(root)}`);
  const present = stopFilePresent(root);
  assert(typeof present === "boolean", `stopFileAction read the stop file's presence as ${JSON.stringify(present)}`);
  if (!present) return null;
  return { mode: "stop", stopReason: `stop file ${STOP_FILE} present`, exitCode: 0, stopKind: "stopfile" };
}

export function earlyAction({ state, maxTickets, maxMinutes, floor, now, root }) {
  assert(typeof maxTickets === "number", `earlyAction decides the invocation's next move against the ${JSON.stringify(maxTickets)}-ticket ceiling`);
  assert(typeof maxMinutes === "number", `earlyAction decides it against the ${JSON.stringify(maxMinutes)}-minute wall clock`);
  const budget = wallClockAction(state, maxMinutes, now);
  if (budget) return budget;
  const floorStop = floorStopAction({ state, maxMinutes, floor, now });
  if (floorStop) return resyncAction(state) ?? floorStop;
  return retryAction(state) ?? resyncAction(state) ?? repairResumeAction(state) ?? absorbAction(state) ?? stopFileAction(root) ?? ticketBudgetAction(state, maxTickets);
}

export async function nextAction({ state, maxTickets, maxMinutes, floor, now, gh, root, errOut, summary = null, beforePick = null, humanOnly }) {
  assert(typeof root === "string", `nextAction decides what the invocation does next for the tree under ${JSON.stringify(root)}`);
  assert(typeof gh === "function", `nextAction asks the tracker through ${JSON.stringify(typeof gh)} when the early actions have none`);
  assert(typeof humanOnly === "boolean", `nextAction decides the pick under a human-only lock of ${JSON.stringify(humanOnly)}; it carries the night's lock down to the pick`);
  const early = earlyAction({ state, maxTickets, maxMinutes, floor, now, root });
  if (early) return early;
  const absorbEarly = beforePick?.();
  if (absorbEarly) return absorbEarly;
  const { pick, action } = await pickOrStop({ gh, root, state, summary, errOut, humanOnly });
  if (action) return action;
  if (pick.picked) {
    state.tried.add(pick.issue.number);
    state.tickets++;
    return { mode: "ticket", pick, repairBug: null };
  }
  return drainedQueueAction({ state, gh, pick, errOut });
}
