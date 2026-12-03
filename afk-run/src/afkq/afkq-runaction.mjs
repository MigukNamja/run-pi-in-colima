import { STAGING_BRANCH } from "../afksync.mjs";
import { recordRejection } from "../afkblame.mjs";
import { gitOut } from "../afkgit.mjs";
import { fileOrUpdateMergeBlockedBug } from "../afkmergebug.mjs";
import { applySyncOutcome, boundaryAfterSession } from "../afkoutcome.mjs";
import { parkedOutcome } from "../afkparkflow.mjs";
import { captureTicketBases, humanOnlyDenialFor, recordStreamEvent } from "../sessionrecord.mjs";
import { newReviewLedger, reviewInvoked, reviewLine, reviewVerdict } from "./afkq-review.mjs";
import { noteModelMarkers } from "./afkq-banner.mjs";
import { captureWatchdog } from "../watchdogcapture.mjs";
import { escalationFor } from "./afkq-escalate.mjs";
import { preLandingCheck } from "./afkq-labels.mjs";
import { guardRun } from "./afkq-guards.mjs";
import { composePrompt, failedSessionOutcome } from "./afkq-outcomes.mjs";
import { newInventoryRecorder } from "./afkq-callinventory.mjs";
import { boundaryViaFor, postNoteFor, runSession } from "./afkq-session.mjs";
import { setupStatusLine, strandedCommitsSinceLastBoundary } from "./afkq-setup.mjs";

function commitsBetween(root, from, to) {
  if (gitOut(["rev-parse", "--verify", "--quiet", to], root) === null) return 0;
  const out = gitOut(["rev-list", "--count", `${from}..${to}`], root);
  if (out === null || out.trim() === "") return null;
  const n = Number(out);
  return Number.isInteger(n) ? n : null;
}

function changedFilesBetween(root, from, to) {
  const out = gitOut(["diff", "--name-only", `${from}..${to}`], root);
  return out === null ? null : out.split("\n").map((l) => l.trim()).filter(Boolean);
}

function sessionReview({ rejected, ledger, mode, state, startTip, root, ticket, errOut, night }) {
  if (rejected) return null;
  const review = judgeReview({ ledger, mode, state, startTip, root });
  errOut.write(reviewLine(review));
  (night.reviews ??= []).push({ ticket, ...review });
  return review;
}

function judgeReview({ ledger, mode, state, startTip, root }) {
  if (mode !== "ticket" || reviewInvoked(ledger)) return reviewVerdict({ ledger, mode, owedCommits: 0, ownCommits: 0 });
  return reviewVerdict({
    ledger,
    mode,
    owedCommits: commitsBetween(root, state.ticketStartTip || "HEAD", STAGING_BRANCH),
    ownCommits: commitsBetween(root, startTip || "HEAD", STAGING_BRANCH),
    changedFiles: changedFilesBetween(root, state.ticketStartTip || "HEAD", STAGING_BRANCH),
  });
}

export async function runAction({ action, state, summary, turn, floor = null, now = () => Date.now() }) {
  const { root, syncArgs, errOut, out, outboxDir, night } = turn;
  if (action.mode === "resync") {
    const sync = await boundaryAfterSession(syncArgs);
    return await applySyncOutcome({ sync, mode: "resync", state, summary, errOut, turn });
  }
  night.sessions[action.mode] = (night.sessions[action.mode] ?? 0) + 1;
  captureTicketBases(state, action.mode, root);
  const prompt = composePrompt({
    mode: action.mode,
    pick: action.pick,
    repairBugNumber: state.repairBugNumber,
    lastRefusal: state.lastRefusal,
    lastRejection: state.lastRejection,
    recent: strandedCommitsSinceLastBoundary(root),
    template: turn.promptTemplate, reviewBase: state.reviewBase, humanOnly: night.humanOnly === true,
  });
  const recordCall = newInventoryRecorder({ env: process.env, root, action });
  const lastCall = { name: null, args: null };
  const attempts = [];
  const ledger = newReviewLedger();
  const startTip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  const { runResult, rejected, watch } = await runSession({
    run: turn.run,
    agent: turn.agent,
    sandbox: turn.sandbox,
    maxIterations: turn.maxIterations,
    env: turn.env,
    prompt,
    hooks: turn.hooks,
    root,
    onEvent: (event) => {
      noteModelMarkers(state, event);
      recordCall(event);
      recordStreamEvent({ lastCall, attempts, ledger, event });
    },
  });
  out.write(`${setupStatusLine(outboxDir)}\n`);
  const ticket = action.mode === "ticket" ? (action.pick?.issue?.number ?? null) : null;
  const watchdog = rejected ? captureWatchdog({ watch, rejected, now, floor, ticket, mode: action.mode, root, outboxDir, state, night, errOut }) : null;
  const denial = await humanOnlyDenialFor({ agent: turn.agent, root, runResult, rejected, attempts });
  const escalate = escalationFor({ turn, ticket, state, summary });
  const review = sessionReview({ rejected, ledger, mode: action.mode, state, startTip, root, ticket, errOut, night });
  const guard = await guardRun({
    rejected,
    runResult,
    mode: action.mode,
    ticket,
    denial,
    watchdog,
    review,
    postNote: postNoteFor({ action, ghFn: turn.ghFn, outboxDir, errOut }),
    escalate,
    agent: turn.agent,
    root,
    state,
    summary,
    errOut,
  });
  if (guard.next === "failed") {
    recordRejection({ state, action, detail: guard.detail, sessionRetries: turn.sessionRetries, tool: lastCall });
    return await failedSessionOutcome({
      action,
      state,
      summary,
      syncArgs,
      errOut,
      stopReason: guard.stopReason,
      detail: guard.detail,
      startTip, kind: guard.kind, watchdog,
      sessionRetries: turn.sessionRetries,
      retryBackoffMs: turn.retryBackoffMs,
      sleep: turn.sleep, turn, escalate,
    });
  }
  if (guard.next === "continue" || guard.next === "stop") return guard;
  await preLandingCheck({ ghFn: turn.ghFn, ticket, state, errOut });
  state.boundaryVia = boundaryViaFor(action.mode);
  const sync = await boundaryAfterSession(syncArgs);
  const parked = await parkedOutcome({ sync, ticket, turn, startTip, state, summary, file: fileOrUpdateMergeBlockedBug });
  if (parked) return parked;
  return await applySyncOutcome({ sync, mode: action.mode, state, summary, errOut, turn });
}
