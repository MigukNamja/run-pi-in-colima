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

const resultText = (obj, sep) => (obj.result?.content ?? []).map((c) => c?.text ?? "").join(sep);

const TRUSTED_SKILL_ROOT = "/home/agent/.agents/skills";

function loadedFromTrustedRoot(obj) {
  const text = resultText(obj, "");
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
  const text = resultText(obj, " ").replace(/\s+/g, " ").trim();
  return `the call errored${text ? `: ${text.slice(0, FAILURE_TEXT_MAX)}` : ""}`;
}

export const reviewInvoked = (ledger) => ledger.invoked.includes(REVIEW_SKILL);

export const streamObserved = (ledger) => ledger.rawSeen > 0;

export function reviewRefusalDetail(ticket, review = null) {
  if (review?.reason) return `unreviewed [${review.verdict}]: ${review.reason} (#${ticket}; a printed review line does not count)`;
  return `unreviewed: the session for #${ticket} committed but the runner observed no successful \`${REVIEW_SKILL}\` skill call in its tool stream — the review step is required, and a printed review line does not count`;
}

export const PROSE_ONLY_RE = /\.md$/i;

export const proseOnly = (files) => Array.isArray(files) && files.length > 0 && files.every((f) => PROSE_ONLY_RE.test(f));

export function reviewVerdict({ ledger, mode, owedCommits, ownCommits, changedFiles = null }) {
  if (reviewInvoked(ledger)) return { verdict: "reviewed", reason: `a successful \`${REVIEW_SKILL}\` skill call was observed` };
  if (mode !== "ticket") return { verdict: "not-needed", reason: `a ${mode} session owes no review` };
  if (owedCommits === 0) return { verdict: "not-needed", reason: "the ticket has no commits since its start tip, so there is nothing to review" };
  if (proseOnly(changedFiles)) return { verdict: "not-needed", reason: `the ticket's ${changedFiles.length} changed file(s) are all Markdown prose — no code to review, so a skipped review is a valid skip, not a failure` };
  if (!streamObserved(ledger)) return { verdict: "unobserved", reason: "the tool stream carried no raw events, so the review gate cannot judge it" };
  const carried = ownCommits === 0 && owedCommits !== null ? `; this session added no commits, but ${owedCommits} commit(s) from an earlier attempt are still unreviewed` : "";
  if (ledger.failed.length > 0) return { verdict: "call-failed", reason: `a \`${REVIEW_SKILL}\` skill call was made but ${ledger.failed.at(-1)} — fix the call and run it again${carried}` };
  if (ledger.subagentCalls > 0) return { verdict: "subagent-instead", reason: `a subagent was used but a subagent does not count — call the \`${REVIEW_SKILL}\` skill itself${carried}` };
  return { verdict: "not-called", reason: `no \`${REVIEW_SKILL}\` skill call was observed — call the skill${carried}` };
}

export const reviewLine = ({ verdict, reason }) => `review: ${verdict} — ${reason}\n`;

export const unobservedDetail = (ticket) =>
  `unobserved: the session for #${ticket} committed but the runner's tool stream carried no raw events at all — the review gate cannot judge a stream it never received (runner logging misconfigured, or the pi event shape changed), so the night stops instead of parking every ticket as unreviewed`;
