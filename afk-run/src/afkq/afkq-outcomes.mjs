import { noteRejectionSignature } from "../afkblame.mjs";
import { landFailedSessionWork, MAX_CONSECUTIVE_FAILURES, noProgressStop } from "../afkoutcome.mjs";
import { parkUnreviewed } from "../sessionrecord.mjs";
import { endTicket } from "./afkq-banner.mjs";
import { buildAbsorbPrompt, buildRepairPrompt, buildTicketPrompt } from "./afkq-prompt.mjs";

export function composePrompt({ mode, pick, repairBugNumber, lastRefusal, lastRejection, recent, template, reviewBase, humanOnly = true }) {
  if (mode === "absorb") return buildAbsorbPrompt({ recentCommits: recent }) + "\n\n" + template;
  if (mode === "repair") {
    return buildRepairPrompt({ bugNumber: repairBugNumber, refusalKind: lastRefusal?.kind ?? null, refusal: lastRefusal, recentCommits: recent }) + "\n\n" + template;
  }
  return buildTicketPrompt({ issue: pick.issue, recentCommits: recent, previousAttempt: lastRejection, reviewBase, humanOnly }) + "\n\n" + template;
}

export async function landedOrEnvStop({ action, state, kind, detail, ...rest }) {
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
  if (landed.next !== "unlanded") return landed;
  if (action.mode === "ticket" && state.retryAttempts < sessionRetries) {
    endTicket({ state, errOut, n: action.pick.issue.number, glyph: "✘", detail: `${stopReason} (attempt ${state.retryAttempts + 1}/${sessionRetries + 1}), retrying` });
    state.retryAttempts++;
    state.retryAction = action;
    if (retryBackoffMs > 0) await sleep(retryBackoffMs);
    errOut.write(
      `AFK queue: ${stopReason} on #${action.pick.issue.number} — retrying the same ticket (attempt ${state.retryAttempts + 1} of ${sessionRetries + 1}).\n`,
    );
    return { next: "continue" };
  }
  if (escalate && kind === "unreviewed") {
    await escalate({ why: `the session committed its work but skipped the required self-review on every attempt (${state.retryAttempts + 1} of them).`, tried: `Each attempt's commits were held back and parked, never landed. Last failure: ${detail}` });
  }
  return exhaustedOutcome({ action, state, summary, syncArgs, errOut, stopReason, kind });
}

export function exhaustedOutcome({ action, state, summary, syncArgs, errOut, stopReason, kind }) {
  if (action.mode === "ticket") endTicket({ state, errOut, n: action.pick.issue.number, glyph: "✘", detail: stopReason });
  state.retryAttempts = 0;
  state.lastRejection = null;
  summary.failed++;
  state.consecutiveFailures++;
  if (state.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    return noProgressStop(state, action.mode === "ticket" ? "every ticket in a row exhausted its attempts" : "the boundary cannot land the work");
  }
  if (kind === "unreviewed") parkUnreviewed({ root: syncArgs.repoRoot, ticket: action.pick.issue.number, startTip: state.ticketStartTip, errOut });
  if (action.mode === "ticket") {
    errOut.write(`AFK queue: ${stopReason} on #${action.pick.issue.number} — it stays open; the queue moves on.\n`);
    return { next: "continue" };
  }
  state.resyncPending = true;
  errOut.write(`AFK queue: ${stopReason} — the landing is retried without a session before the queue moves on.\n`);
  return { next: "continue" };
}
