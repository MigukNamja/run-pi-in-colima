import assert from "node:assert/strict";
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
  assert(typeof root === "string", `commitsBetween counts the commits ${JSON.stringify(from)}..${JSON.stringify(to)} under ${JSON.stringify(root)}`);
  assert(typeof to === "string", `commitsBetween counts what ${JSON.stringify(from)} owes ${JSON.stringify(to)}, the range the ticket's review is judged over`);
  if (gitOut(["rev-parse", "--verify", "--quiet", to], root) === null) return 0;
  const out = gitOut(["rev-list", "--count", `${from}..${to}`], root);
  if (out === null || out.trim() === "") return null;
  const n = Number(out);
  return Number.isInteger(n) ? n : null;
}

function changedFilesBetween(root, from, to) {
  assert(typeof from === "string", `changedFilesBetween diffs ${JSON.stringify(from)}..${JSON.stringify(to)} to list what the session touched`);
  assert(typeof root === "string", `changedFilesBetween asks ${JSON.stringify(root)} for that file list`);
  const out = gitOut(["diff", "--name-only", `${from}..${to}`], root);
  return out === null ? null : out.split("\n").map((l) => l.trim()).filter(Boolean);
}

function sessionReview({ rejected, ledger, mode, state, startTip, root, ticket, errOut, night }) {
  assert(typeof ledger === "object", `sessionReview judges the session's review off the ${typeof ledger} the stream recorded tool calls into`);
  assert(typeof errOut.write === "function", `sessionReview prints the review's verdict line to ${JSON.stringify(typeof errOut.write)}`);
  if (rejected) return null;
  const review = judgeReview({ ledger, mode, state, startTip, root });
  errOut.write(reviewLine(review));
  (night.reviews ??= []).push({ ticket, ...review });
  return review;
}

function judgeReview({ ledger, mode, state, startTip, root }) {
  assert(typeof root === "string", `judgeReview asks ${JSON.stringify(typeof root)} for the commits and files this ticket owes over ${STAGING_BRANCH}`);
  assert(typeof ledger === "object", `judgeReview reads the calls this session made off the ${typeof ledger}`);
  if (mode !== "ticket" || reviewInvoked(ledger)) return reviewVerdict({ ledger, mode, owedCommits: 0, ownCommits: 0 });
  return reviewVerdict({
    ledger,
    mode,
    owedCommits: commitsBetween(root, state.ticketStartTip || "HEAD", STAGING_BRANCH),
    ownCommits: commitsBetween(root, startTip || "HEAD", STAGING_BRANCH),
    changedFiles: changedFilesBetween(root, state.ticketStartTip || "HEAD", STAGING_BRANCH),
  });
}

async function runTicketSession({ action, state, turn, root, night }) {
  assert(typeof turn.run === "function", `runTicketSession runs the ${JSON.stringify(action.mode)} session through a runner handed as ${JSON.stringify(typeof turn.run)}, and a runner that is not a function would throw only after the ticket bases were already captured`);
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
  assert(startTip === null || typeof startTip === "string", `runTicketSession pins the session's start at ${JSON.stringify(startTip)}, and the parked and failed outcomes both diff the session's own commits from that tip`);
  return { runResult, rejected, watch, startTip, lastCall, attempts, ledger };
}

export async function runAction({ action, state, summary, turn, floor = null, now = () => Date.now() }) {
  const { root, syncArgs, errOut, out, outboxDir, night } = turn;
  assert(typeof root === "string", `runAction runs the ${JSON.stringify(action.mode)} session under ${JSON.stringify(root)} and lands through the boundary`);
  assert(typeof summary.landed === "number", `runAction counts the night's landings from ${JSON.stringify(summary.landed)}`);
  if (action.mode === "resync") {
    const sync = await boundaryAfterSession(syncArgs);
    return await applySyncOutcome({ sync, mode: "resync", state, summary, errOut, turn });
  }
  const { runResult, rejected, watch, startTip, lastCall, attempts, ledger } = await runTicketSession({ action, state, turn, root, night });
  out.write(`${setupStatusLine(outboxDir)}\n`);
  const pickIssue = action.mode === "ticket" ? (action.pick?.issue) : null;
  const ticket = pickIssue?.number ?? null;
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
