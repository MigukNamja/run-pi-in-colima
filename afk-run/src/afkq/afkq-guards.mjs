import assert from "node:assert/strict";
import { blockedLine, unreviewedOutcome } from "../sessionrecord.mjs";
import { STAGING_BRANCH } from "../afksync.mjs";
import { postWatchdogNote } from "../watchdogcapture.mjs";
import { summarySkip } from "./afkq-closeticket.mjs";
import { finalTurnError } from "./afkq-settings.mjs";
import { stagingCommitsAfterSession, UNOBSERVED } from "./afkq-sweep.mjs";
import { CONSOLE_COLS, fitLine, indented } from "./afkq-consoleline.mjs";

export function rejectedLines(why) {
  assert(typeof why === "string" && why.length > 0, `the rejection is printed twice — once as the console line and once indented under it — and an empty one would print a rejected run that says nothing about why`);
  const headline = fitLine(`AFK run rejected: ${why}`);
  assert([...headline].length <= CONSOLE_COLS, `the rejection is read on an 80-column console, and a headline of ${[...headline].length} columns would run the reason off the console the run is being watched on`);
  return `${headline}\n${indented(why)}\n`;
}

export function turnErrorLines(turnError) {
  assert(typeof turnError === "string" && turnError.length > 0, `the guard says the model's final turn errored with ${JSON.stringify(turnError)} and that it is syncing what landed anyway, and an empty error would tell the human a turn errored with nothing to read`);
  const headline = fitLine(`AFK guard: final model turn errored (${turnError}); syncing what landed`);
  assert([...headline].length <= CONSOLE_COLS, `the guard's line is read on an 80-column console, and a headline of ${[...headline].length} columns would run the error off the console the run is being watched on`);
  return `${headline}\n${indented(`final model turn errored: ${turnError}`)}\n`;
}

export async function blockedSkip({ ticket, denial, postNote, escalate = null, state, summary, errOut }) {
  assert(Number.isInteger(ticket) || typeof ticket === "string", `blockedSkip prints the ticket whose work is by design not landable, ${JSON.stringify(ticket)}, and a ticket that is neither a number nor text would print a refusal naming no ticket`);
  assert(typeof denial === "string" && denial.length > 0, `the human-only path that was refused (${JSON.stringify(denial)}) is what the reader is told the ticket needs, and an empty one would print a refusal with no path in it`);
  errOut.write(blockedLine({ ticket, denial }));
  if (postNote) await postNote();
  summarySkip(state, summary);
  if (escalate) await escalate({ why: `a write to the human-only path \`${denial}\` was refused: the ticket's work is by design not landable by an agent.`, tried: "Nothing was committed; the edit was refused by the read-only human-only mount." });
  return { next: "continue" };
}

export async function rejectedOutcome({ rejected, blocked, watchdog, errOut }) {
  assert(errOut === undefined || errOut === null || typeof errOut.write === "function", `a rejected run is printed to errOut, and the caller handed it ${typeof errOut}, so the refusal would go nowhere and the queue would move on saying nothing`);
  const why = rejected?.message ?? rejected;
  assert(typeof why === "string" && why.length > 0, `a rejection ends the run with ${JSON.stringify(why)} as its reason, and a rejection that carries no reason would end the run with nothing the human can read`);
  if (blocked) return blockedSkip(blocked);
  errOut.write(rejectedLines(why));
  if (watchdog) await postWatchdogNote(watchdog.postNote, errOut);
  return { next: "failed", stopReason: "run rejected", detail: `run rejected: ${why}` };
}

export async function noCommits({ blocked, mode, state, summary, errOut, escalate = null }) {
  assert(typeof mode === "string" && mode.length > 0, `noCommits prints which session kind produced nothing, ${JSON.stringify(mode)}, and the repair it starts is worded per kind, so an empty one would retry a landing whose session kind was never said`);
  assert(state === undefined || state === null || Number.isInteger(state.repairFailures), `a repair run that commits nothing counts its failure on the state the queue carries between runs, and a counter that is not a number would lose the count the next boundary reads`);
  if (blocked) return blockedSkip(blocked);
  if (mode === "ticket") {
    summarySkip(state, summary);
    if (escalate) await escalate({ why: "the session committed nothing, so the ticket is unlandable as written.", tried: "The session ended with no commits on the staging branch." });
    return { next: "continue" };
  }
  state.repairFailures++;
  state.resyncPending = true;
  errOut.write(`AFK queue: the ${mode} session produced no commits — the landing is retried without a session before the queue moves on.\n`);
  return { next: "continue" };
}

export async function guardRun({ rejected, runResult, mode, ticket, denial, watchdog = null, review, postNote, escalate = null, agent, root, state, summary, errOut }) {
  assert(typeof mode === "string" && mode.length > 0, `the guard decides what a session that produced nothing means by the kind of session it was, ${JSON.stringify(mode)}, and a run with no kind would be judged by the wrong rule`);
  assert(root === undefined || root === null || typeof root === "string", `the guard counts what landed by reading the tree at ${JSON.stringify(root)}, and a run without one would count the commits of whatever tree the launcher sits in`);
  const blocked = denial && mode === "ticket" ? { ticket, denial, postNote, escalate, state, summary, errOut } : null;
  if (rejected) return rejectedOutcome({ rejected, blocked, watchdog: watchdog ? { ...watchdog, postNote } : null, errOut });
  if (postNote) await postNote();
  return guardCommits({ runResult, mode, ticket, review, agent, root, state, summary, errOut, blocked, escalate });
}

export async function guardCommits({ runResult, mode, ticket, review, agent, root, state, summary, errOut, blocked, escalate = null }) {
  assert(typeof root === "string" && root.length > 0, `the guard asks whether the session committed by counting the commits on ${STAGING_BRANCH} in ${JSON.stringify(root)}, and an empty root would count the tree the launcher happens to sit in`);
  assert(agent === undefined || agent === null || typeof agent === "object", `the guard first asks whether the session's final model turn errored, which it reads from the agent's session record, and an agent that is not one would fail the guard before it counted a single commit`);
  const turnError = await finalTurnError(agent, root, runResult);
  if (turnError) {
    errOut.write(turnErrorLines(turnError));
    return { next: "failed", stopReason: "errored final turn", detail: `final model turn errored: ${turnError}` };
  }
  const aheadCount = stagingCommitsAfterSession(root);
  if (aheadCount === UNOBSERVED) return { next: "failed", stopReason: "unobserved commits", detail: `git could not count the commits on ${STAGING_BRANCH} after the session for #${ticket}, so whether it committed is unobserved` };
  if (aheadCount === null || aheadCount === "0") return noCommits({ blocked, mode, state, summary, errOut, escalate });
  return unreviewedOutcome({ review, ticket, root, state, summary, errOut }) ?? { next: "sync" };
}
