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
import { humanOnlyDenial } from "./humanonlydenial.mjs";
import { execFileSync } from "node:child_process";
import { parkStrand } from "./afkparked.mjs";
import { STAGING_BRANCH } from "./afksync.mjs";
import { humanOnlySurface, SET_REL } from "./humanonlymounts.mjs";

const ATTEMPT_CAP = 200;

const WATCHDOG_KILL = /idle for \d+ seconds|no output received/i;

export function rememberedCall({ lastCall, attempts, event }) {
  lastCall.name = event.name;
  lastCall.args = event.formattedArgs;
  if (attempts.length < ATTEMPT_CAP) attempts.push({ name: event.name, args: event.formattedArgs });
}

function gitLine(root, args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

export function captureTicketBases(state, mode, root) {
  if (mode !== "ticket") return;
  if (state.retryAttempts !== 0) return;
  state.ticketStartTip = gitLine(root, ["rev-parse", "--verify", "--quiet", STAGING_BRANCH]);
  state.reviewBase = gitLine(root, ["merge-base", "main", STAGING_BRANCH]) ?? gitLine(root, ["rev-parse", "main"]) ?? "unavailable";
}

export const REVIEW_SKILL = "code-review";

const FAILURE_TEXT_MAX = 60;

export function newReviewLedger() {
  return { pending: new Map(), invoked: [], rawSeen: 0, failed: [], subagentCalls: 0 };
}

function parsedRaw(event) {
  if (event?.type !== "raw") return null;
  try {
    return JSON.parse(event.line);
  } catch {
    return null;
  }
}

const TRUSTED_SKILL_ROOT = "/home/agent/.agents/skills";

function loadedFromTrustedRoot(obj) {
  const text = (obj.result?.content ?? []).map((c) => c?.text ?? "").join("");
  const from = /^Loaded skill '([^']*)' from (\S+?)\/SKILL\.md\./.exec(text);
  return from !== null && from[2] === `${TRUSTED_SKILL_ROOT}/${from[1]}`;
}

function noteToolStart(ledger, obj) {
  if (obj.toolName === "subagent") ledger.subagentCalls++;
  if (obj.toolName === "skill") ledger.pending.set(obj.toolCallId, String(obj.args?.name ?? ""));
}

function noteToolEnd(ledger, obj) {
  const name = ledger.pending.get(obj.toolCallId);
  ledger.pending.delete(obj.toolCallId);
  if (obj.isError !== true && loadedFromTrustedRoot(obj)) ledger.invoked.push(name);
  else if (name === REVIEW_SKILL) ledger.failed.push(failureReason(obj));
}

export function noteReviewEvent(ledger, event) {
  if (event?.type === "raw") ledger.rawSeen++;
  const obj = parsedRaw(event);
  if (obj?.type === "tool_execution_start") noteToolStart(ledger, obj);
  if (obj?.type === "tool_execution_end" && ledger.pending.has(obj.toolCallId)) noteToolEnd(ledger, obj);
}

function failureReason(obj) {
  if (obj.isError !== true) return "the skill loaded from outside the trusted skills root";
  const text = (obj.result?.content ?? []).map((c) => c?.text ?? "").join(" ").replace(/\s+/g, " ").trim();
  return `the call errored${text ? `: ${text.slice(0, FAILURE_TEXT_MAX)}` : ""}`;
}

export function recordStreamEvent({ lastCall, attempts, ledger, event }) {
  if (event?.type === "toolCall") rememberedCall({ lastCall, attempts, event });
  noteReviewEvent(ledger, event);
}

export const reviewInvoked = (ledger) => ledger.invoked.includes(REVIEW_SKILL);

export const streamObserved = (ledger) => ledger.rawSeen > 0;

export function reviewRefusalDetail(ticket, review = null) {
  if (review?.reason) return `unreviewed [${review.verdict}]: ${review.reason} (#${ticket}; a printed review line does not count)`;
  return `unreviewed: the session for #${ticket} committed but the runner observed no successful \`${REVIEW_SKILL}\` skill call in its tool stream — the review step is required, and a printed review line does not count`;
}

export function reviewVerdict({ ledger, mode, owedCommits, ownCommits }) {
  if (reviewInvoked(ledger)) return { verdict: "reviewed", reason: `a successful \`${REVIEW_SKILL}\` skill call was observed` };
  if (mode !== "ticket") return { verdict: "not-needed", reason: `a ${mode} session owes no review` };
  if (owedCommits === 0) return { verdict: "not-needed", reason: "the ticket has no commits since its start tip, so there is nothing to review" };
  if (!streamObserved(ledger)) return { verdict: "unobserved", reason: "the tool stream carried no raw events, so the review gate cannot judge it" };
  const carried = ownCommits === 0 ? `; this session added no commits, but ${owedCommits} commit(s) from an earlier attempt are still unreviewed` : "";
  if (ledger.failed.length > 0) return { verdict: "call-failed", reason: `a \`${REVIEW_SKILL}\` skill call was made but ${ledger.failed.at(-1)} — fix the call and run it again${carried}` };
  if (ledger.subagentCalls > 0) return { verdict: "subagent-instead", reason: `a subagent was used but a subagent does not count — call the \`${REVIEW_SKILL}\` skill itself${carried}` };
  return { verdict: "not-called", reason: `no \`${REVIEW_SKILL}\` skill call was observed — call the skill${carried}` };
}

export const reviewLine = ({ verdict, reason }) => `review: ${verdict} — ${reason}\n`;

export const unobservedDetail = (ticket) =>
  `unobserved: the session for #${ticket} committed but the runner's tool stream carried no raw events at all — the review gate cannot judge a stream it never received (runner logging misconfigured, or the pi event shape changed), so the night stops instead of parking every ticket as unreviewed`;

export function unreviewedOutcome({ mode, reviewed, observed = true, review = null, ticket, root, state, summary, errOut }) {
  if (mode !== "ticket" || reviewed) return null;
  if (!observed) {
    parkUnobserved({ root, ticket, startTip: state.ticketStartTip, errOut });
    summary.failed++;
    return { next: "stop", kind: "unobserved", stopReason: `review gate blind on #${ticket} — the runner's tool stream carried no events (unobserved)`, exitCode: 1, detail: unobservedDetail(ticket) };
  }
  return { next: "failed", kind: "unreviewed", stopReason: "review skipped", detail: reviewRefusalDetail(ticket, review) };
}

export function parkUnreviewed({ root, ticket, startTip, errOut }) {
  const r = parkStrand({ root, ticket, kind: "unreviewed", startTip, detail: reviewRefusalDetail(ticket) });
  const where = r.parked ? `parked on ${r.ref} (tip ${r.parkedTip.slice(0, 7)}); afk/staging is back at the ticket's pre-session tip` : `parking refused (${r.why}) — the strand stays on afk/staging`;
  errOut.write(`AFK queue: #${ticket}'s unreviewed commits ${where}; the ticket stays open.\n`);
}

export function parkUnobserved({ root, ticket, startTip, errOut }) {
  const r = parkStrand({ root, ticket, kind: "unobserved", startTip, detail: unobservedDetail(ticket) });
  errOut.write(`AFK queue: #${ticket}'s commits ${r.parked ? `parked on ${r.ref}` : `left on ${STAGING_BRANCH} (parking refused: ${r.why})`}, not landed; the night stops — ${unobservedDetail(ticket)}.\n`);
}

export function attemptedCalls({ rejected, attempts }) {
  if (!WATCHDOG_KILL.test(String(rejected?.message ?? ""))) return [];
  return attempts;
}

async function sessionTranscripts(agent, repoRoot, runResult) {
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
  return out;
}

export async function humanOnlyDenialFor({ agent, root, runResult, rejected, attempts = [] }) {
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
  return `AFK queue: #${ticket} blocked — a write to the human-only path \`${denial}\` was refused: the human-only image path set (${SET_REL}) is mounted read-only in the sandbox, so the edit cannot happen and there is nothing to commit. The ticket stays open and the queue moves on.\n`;
}
