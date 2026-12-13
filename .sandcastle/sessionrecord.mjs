#!/usr/bin/env node
/**
 * Seam: a queue run -> what the session's own record says about it (#698).
 *
 * Three readings of the same artifact, the host session pi writes per run: the
 * transcripts the human-only classification is derived from
 * (humanonlydenial.mjs), the final turn's error, and — only when the run
 * rejected as a silent session, never on an infrastructure failure — the tool
 * calls the runner itself observed (an attempt is not proof the wall fired).
 *
 * The blocked wording lives here too, beside the evidence that triggers it, so
 * the queue's guard only decides WHEN a run is blocked, never what it says.
 */
import assert from "node:assert/strict";
import { humanOnlyDenial } from "./humanonlydenial.mjs";
import { execFileSync } from "node:child_process";
import { parkStrand } from "./afkparked-lib.mjs";
import { noteReviewEvent, reviewRefusalDetail, unobservedDetail } from "./afkq/afkq-review.mjs";
import { STAGING_BRANCH } from "./afksync.mjs";
import { humanOnlySurface, SET_REL } from "./humanonlymounts.mjs";

const ATTEMPT_CAP = 200;

const WATCHDOG_KILL = /idle for \d+ seconds|no output received/i;

export function rememberedCall({ lastCall, attempts, event }) {
  assert(lastCall !== null && typeof lastCall === "object", `rememberedCall records the last tool call on ${JSON.stringify(lastCall)}, and the runner's own observed calls are read back off that object when a session is judged unobserved`);
  assert(Array.isArray(attempts), `rememberedCall appends to ${typeof attempts} of observed calls under a ${ATTEMPT_CAP}-call cap, and the cap is a length test on that array — a non-array would record no calls at all`);
  lastCall.name = event.name;
  lastCall.args = event.formattedArgs;
  if (attempts.length < ATTEMPT_CAP) attempts.push({ name: event.name, args: event.formattedArgs });
}

function gitLine(root, args) {
  assert(typeof root === "string" && root.length > 0, `gitLine asks git to answer in ${JSON.stringify(root)}, and an empty path runs it in the process's own directory and reads another checkout's tip as this ticket's base`);
  assert(Array.isArray(args) && args.length > 0, `gitLine was handed ${JSON.stringify(args)} to ask git, and a query with no arguments answers its own usage and records no base at all`);
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

export function captureTicketBases(state, mode, root) {
  if (mode !== "ticket") return;
  if (state.retryAttempts !== 0) return;
  assert(typeof root === "string" && root.length > 0, `captureTicketBases reads the base the ticket's commits are diffed against out of ${JSON.stringify(root)}, and an empty path reads it from whatever directory the process happens to be in`);
  state.ticketStartTip = gitLine(root, ["rev-parse", "--verify", "--quiet", STAGING_BRANCH]);
  state.reviewBase = gitLine(root, ["merge-base", "main", STAGING_BRANCH]) ?? gitLine(root, ["rev-parse", "main"]) ?? "unavailable";
  assert(typeof state.reviewBase === "string" && state.reviewBase.length > 0, `captureTicketBases recorded ${JSON.stringify(state.reviewBase)} as the base the review prompt diffs against, and a base that is empty or absent reviews the ticket against nothing`);
}

export function recordStreamEvent({ lastCall, attempts, ledger, event }) {
  assert(event === null || event === undefined || typeof event === "object", `recordStreamEvent was streamed an event of type ${event === null || event === undefined ? String(event) : typeof event}, and anything that is not an event object carries no type to branch on, so the runner's tool call is recorded nowhere`);
  assert(ledger !== null && ledger !== undefined && typeof ledger === "object", `recordStreamEvent notes the stream in a ledger of type ${ledger === null || ledger === undefined ? String(ledger) : typeof ledger}, and a ledger that is not one leaves the review gate blind and the night stops as unobserved`);
  if (event?.type === "toolCall") rememberedCall({ lastCall, attempts, event });
  noteReviewEvent(ledger, event);
}

const ACCEPTED = new Set(["reviewed", "not-needed"]);

export function unreviewedOutcome({ review, ticket, root, state, summary, errOut }) {
  assert(Number.isInteger(summary?.failed), `unreviewedOutcome counts a blind review gate against ${JSON.stringify(summary?.failed)}, and the night's summary is reported to the human from that count`);
  assert(review === null || review === undefined || typeof review === "object", `unreviewedOutcome is handed the review verdict ${JSON.stringify(review)}, and both branches read a verdict off it — anything else would be judged unreviewed for a reason the refusal detail cannot name`);
  if (ACCEPTED.has(review?.verdict)) return null;
  if (review?.verdict === "unobserved") {
    parkUnobserved({ root, ticket, startTip: state.ticketStartTip, errOut });
    summary.failed++;
    return { next: "stop", kind: "unobserved", stopReason: `review gate blind on #${ticket} — the runner's tool stream carried no events (unobserved)`, exitCode: 1, detail: unobservedDetail(ticket) };
  }
  return { next: "failed", kind: "unreviewed", stopReason: "review skipped", detail: reviewRefusalDetail(ticket, review ?? null) };
}

export function parkUnreviewed({ root, ticket, startTip, errOut }) {
  assert(Number.isInteger(ticket) && ticket > 0, `parkUnreviewed parks the unreviewed commits of #${JSON.stringify(ticket)}, and a ticket that is not a whole number builds a parked ref no human can find`);
  assert(typeof errOut?.write === "function", `parkUnreviewed tells the human over ${typeof errOut?.write} that the strand was parked and the ticket stays open, and a stream that cannot be written to parks it in silence`);
  const r = parkStrand({ root, ticket, kind: "unreviewed", startTip, detail: reviewRefusalDetail(ticket) });
  const where = r.parked ? `parked on ${r.ref} (tip ${r.parkedTip.slice(0, 7)}); afk/staging is back at the ticket's pre-session tip` : `parking refused (${r.why}) — the strand stays on afk/staging`;
  errOut.write(`AFK queue: #${ticket}'s unreviewed commits ${where}; the ticket stays open.\n`);
}

export function parkUnobserved({ root, ticket, startTip, errOut }) {
  assert(Number.isInteger(ticket) && ticket > 0, `parkUnobserved parks the commits of #${JSON.stringify(ticket)} a blind review gate could not judge, and a ticket that is not a whole number builds a parked ref no human can find`);
  assert(typeof errOut?.write === "function", `parkUnobserved tells the human over ${typeof errOut?.write} that the night stopped on an unjudged gate, and a stream that cannot be written to stops it in silence`);
  const r = parkStrand({ root, ticket, kind: "unobserved", startTip, detail: unobservedDetail(ticket) });
  errOut.write(`AFK queue: #${ticket}'s commits ${r.parked ? `parked on ${r.ref}` : `left on ${STAGING_BRANCH} (parking refused: ${r.why})`}, not landed; the night stops — ${unobservedDetail(ticket)}.\n`);
}

export function attemptedCalls({ rejected, attempts }) {
  assert(rejected === null || rejected === undefined || typeof rejected === "object", `attemptedCalls reads the rejection ${JSON.stringify(rejected)} to tell a silent session from an infrastructure failure, and anything that is not one carries no message to read`);
  const calls = WATCHDOG_KILL.test(String(rejected?.message ?? "")) ? attempts : [];
  assert(Array.isArray(calls), `attemptedCalls hands the classification ${calls === null ? "null" : typeof calls} as the calls the runner itself observed, and anything else is no list of calls to read`);
  return calls;
}

async function sessionTranscripts(agent, repoRoot, runResult) {
  assert(Array.isArray(runResult?.iterations) || runResult?.iterations === undefined || runResult?.iterations === null, `sessionTranscripts scans ${typeof runResult?.iterations} for the session ids to read, and a run result that is neither absent nor a list yields no transcript to read the denial out of`);
  const out = [];
  for (const iteration of runResult?.iterations ?? []) {
    const sessionId = iteration?.sessionId;
    if (!sessionId) continue;
    try {
      const raw = await agent?.sessionStorage?.readHostSession?.(repoRoot, sessionId);
      if (raw) out.push(String(raw));
    } catch {
      continue;
    }
  }
  assert(out.every((text) => typeof text === "string" && text.length > 0), `sessionTranscripts collected ${out.length} transcripts, none of them empty text, and a transcript that is not text is no evidence the human-only wall fired`);
  return out;
}

export async function humanOnlyDenialFor({ agent, root, runResult, rejected, attempts = [] }) {
  assert(typeof root === "string" && root.length > 0, `humanOnlyDenialFor reads the declared human-only set out of ${JSON.stringify(root)}, and an empty path reads the process's own directory and denies a path nobody touched`);
  assert(Array.isArray(attempts), `humanOnlyDenialFor was handed ${attempts === null ? "null" : typeof attempts} of the calls the runner observed as the fallback evidence for a silent session, and anything else is no list of calls for the classification to read`);
  let surface;
  try {
    surface = humanOnlySurface(root);
  } catch {
    return null;
  }
  return humanOnlyDenial({
    surface,
    transcripts: await sessionTranscripts(agent, root, runResult),
    attempts: attemptedCalls({ rejected, attempts }),
  });
}

export function blockedLine({ ticket, denial }) {
  assert(Number.isInteger(ticket) || typeof ticket === "string", `blockedLine names the ticket whose work is by design not landable, ${JSON.stringify(ticket)}, and a ticket that is neither would print a refusal naming no ticket`);
  assert(typeof denial === "string" && denial.length > 0, `blockedLine tells the reader which human-only path (${JSON.stringify(denial)}) was refused, and the path is what they need to make the edit themselves`);
  return `AFK queue: #${ticket} blocked — a write to the human-only path \`${denial}\` was refused: the human-only image path set (${SET_REL}) is mounted read-only in the sandbox, so the edit cannot happen and there is nothing to commit. The ticket stays open and the queue moves on.\n`;
}
