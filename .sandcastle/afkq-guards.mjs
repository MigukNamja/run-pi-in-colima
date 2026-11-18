import { blockedLine, unreviewedOutcome } from "./sessionrecord.mjs";
import { postWatchdogNote } from "./watchdogcapture.mjs";
import { summarySkip } from "./afkq-closeticket.mjs";
import { finalTurnError } from "./afkq-settings.mjs";
import { stagingCommitsAfterSession } from "./afkq-sweep.mjs";

export async function blockedSkip({ ticket, denial, postNote, escalate = null, state, summary, errOut }) {
  errOut.write(blockedLine({ ticket, denial }));
  if (postNote) await postNote();
  summarySkip(state, summary);
  if (escalate) await escalate({ why: `a write to the human-only path \`${denial}\` was refused: the ticket's work is by design not landable by an agent.`, tried: "Nothing was committed; the edit was refused by the read-only human-only mount." });
  return { next: "continue" };
}

export async function rejectedOutcome({ rejected, blocked, watchdog, errOut }) {
  if (blocked) return blockedSkip(blocked);
  const why = rejected?.message ?? rejected;
  errOut.write(`AFK run rejected: ${why}\n`);
  if (watchdog) await postWatchdogNote(watchdog.postNote, errOut);
  return { next: "failed", stopReason: "run rejected", detail: `run rejected: ${why}` };
}

export async function noCommits({ blocked, mode, state, summary, errOut, escalate = null }) {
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

export async function guardRun({ rejected, runResult, mode, ticket, denial, watchdog = null, reviewed = true, observed = true, review = null, postNote, escalate = null, agent, root, state, summary, errOut }) {
  const blocked = denial && mode === "ticket" ? { ticket, denial, postNote, escalate, state, summary, errOut } : null;
  if (rejected) return rejectedOutcome({ rejected, blocked, watchdog: watchdog ? { ...watchdog, postNote } : null, errOut });
  if (postNote) await postNote();
  return guardCommits({ runResult, mode, ticket, reviewed, observed, review, agent, root, state, summary, errOut, blocked, escalate });
}

export async function guardCommits({ runResult, mode, ticket, reviewed = true, observed = true, review = null, agent, root, state, summary, errOut, blocked, escalate = null }) {
  const turnError = await finalTurnError(agent, root, runResult);
  if (turnError) {
    errOut.write(`AFK guard: final model turn errored (${turnError}) — syncing what landed before the ticket's fate is decided.\n`);
    return { next: "failed", stopReason: "errored final turn", detail: `final model turn errored: ${turnError}` };
  }
  const aheadCount = stagingCommitsAfterSession(root);
  if (aheadCount === null || aheadCount === "0") return noCommits({ blocked, mode, state, summary, errOut, escalate });
  return unreviewedOutcome({ mode, reviewed, observed, review, ticket, root, state, summary, errOut }) ?? { next: "sync" };
}
