import assert from "node:assert/strict";
import { noteRejectionSignature } from "../afkblame.mjs";
import { landFailedSessionWork, MAX_CONSECUTIVE_FAILURES, noProgressStop } from "../afkoutcome.mjs";
import { parkUnreviewed } from "../sessionrecord.mjs";
import { endTicket } from "./afkq-banner.mjs";
import { buildAbsorbPrompt, buildRepairPrompt, buildTicketPrompt } from "./afkq-prompt.mjs";

export function composePrompt({ mode, pick, repairBugNumber, lastRefusal, lastRejection, recent, template, reviewBase, humanOnly = true }) {
  assert(typeof mode === "string" && mode.length > 0, `composePrompt picks which session the model is briefed for by the action's mode, ${JSON.stringify(mode)}, and a mode that is not one would brief a session on the wrong ticket`);
  assert(typeof template === "string" && template.length > 0, `every session's prompt is the generated context block above the turn's template, and a template that is not text would hand the model a context block with no turn in it`);
  if (mode === "absorb") return buildAbsorbPrompt({ recentCommits: recent }) + "\n\n" + template;
  if (mode === "repair") {
    return buildRepairPrompt({ bugNumber: repairBugNumber, refusalKind: lastRefusal?.kind ?? null, refusal: lastRefusal, recentCommits: recent }) + "\n\n" + template;
  }
  assert(pick === undefined || pick === null || Number.isInteger(pick.issue.number), `a ticket session is briefed on the one ticket the queue picked, and pick carrying ${JSON.stringify(pick?.issue)} would brief the session on no ticket at all`);
  return buildTicketPrompt({ issue: pick.issue, recentCommits: recent, previousAttempt: lastRejection, reviewBase, humanOnly }) + "\n\n" + template;
}

export async function landedOrEnvStop({ action, state, kind, detail, ...rest }) {
  assert(typeof action === "object" && action !== null, `a failed session's work is landed by the action that ran it, and the queue handed landedOrEnvStop ${typeof action}, so whatever the session committed would be neither landed nor parked`);
  assert(typeof detail === "string" && detail.length > 0, `the reason the session failed (${JSON.stringify(detail)}) is what the landed work is filed under, and an empty one would land a night's commits with no reason recorded`);
  const landed = kind === "unreviewed" ? { next: "unlanded" } : await landFailedSessionWork({ action, mode: action.mode, state, detail, ...rest });
  if (landed.next !== "unlanded") return landed;
  return noteRejectionSignature(state, action, detail) ?? landed;
}

export async function failedSessionOutcome({
  action,
  state,
  summary,
  syncArgs,
  errOut,
  stopReason,
  detail,
  startTip,
  sessionRetries,
  retryBackoffMs,
  sleep,
  watchdog = null, turn, kind = null, escalate = null,
}) {
  const landed = await landedOrEnvStop({ action, state, summary, syncArgs, errOut, stopReason, detail, startTip, watchdog, turn, kind });
  assert(typeof stopReason === "string" && stopReason.length > 0, `every path out of a failed session names why it failed (${JSON.stringify(stopReason)}) — on the ticket's ✘ line, on the retry line and in the exhausted outcome — and an empty one would print a failure with no reason in it`);
  assert(Number.isInteger(state.retryAttempts) && state.retryAttempts >= 0, `the retry decision is ${state.retryAttempts} attempts in of ${sessionRetries + 1}, and a counter that is not a number would retry a ticket the queue had already given up on`);
  if (landed.next !== "unlanded") return landed;
  if (action.mode === "ticket" && state.retryAttempts < sessionRetries) {
    const { issue } = action.pick;
    endTicket({ state, errOut, n: issue.number, glyph: "✘", detail: `${stopReason} (attempt ${state.retryAttempts + 1}/${sessionRetries + 1}), retrying` });
    state.retryAttempts++;
    state.retryAction = action;
    if (retryBackoffMs > 0) await sleep(retryBackoffMs);
    errOut.write(
      `AFK queue: ${stopReason} on #${issue.number} — retrying the same ticket (attempt ${state.retryAttempts + 1} of ${sessionRetries + 1}).\n`,
    );
    return { next: "continue" };
  }
  if (escalate && kind === "unreviewed") {
    await escalate({ why: `the session committed its work but skipped the required self-review on every attempt (${state.retryAttempts + 1} of them).`, tried: `Each attempt's commits were held back and parked, never landed. Last failure: ${detail}` });
  }
  return exhaustedOutcome({ action, state, summary, syncArgs, errOut, stopReason, kind });
}

export function exhaustedOutcome({ action, state, summary, syncArgs, errOut, stopReason, kind }) {
  assert(Number.isInteger(summary.failed) && summary.failed >= 0, `an exhausted outcome is the night's ${summary.failed}th counted failure, and a count that is not a number would leave the night's report short by every ticket the queue gave up on`);
  assert(errOut === undefined || errOut === null || typeof errOut.write === "function", `an exhausted ticket is told on the console why it stays open, and the caller handed it ${typeof errOut}, so the queue would move on saying nothing`);
  if (action.mode === "ticket") {
    const { issue } = action.pick;
    endTicket({ state, errOut, n: issue.number, glyph: "✘", detail: stopReason });
  }
  state.retryAttempts = 0;
  state.lastRejection = null;
  summary.failed++;
  state.consecutiveFailures++;
  if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    return noProgressStop(state, action.mode === "ticket" ? "every ticket in a row exhausted its attempts" : "the boundary cannot land the work");
  }
  if (kind === "unreviewed") {
    const { issue } = action.pick;
    parkUnreviewed({ root: syncArgs.repoRoot, ticket: issue.number, startTip: state.ticketStartTip, errOut });
  }
  if (action.mode === "ticket") {
    const { issue } = action.pick;
    errOut.write(`AFK queue: ${stopReason} on #${issue.number} — it stays open; the queue moves on.\n`);
    return { next: "continue" };
  }
  state.resyncPending = true;
  errOut.write(`AFK queue: ${stopReason} — the landing is retried without a session before the queue moves on.\n`);
  return { next: "continue" };
}
