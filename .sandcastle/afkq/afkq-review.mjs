import assert from "node:assert/strict";

export const REVIEW_SKILL = "code-review";

const FAILURE_TEXT_MAX = 60;

export function newReviewLedger() {
  const ledger = { pending: new Map(), invoked: [], rawSeen: 0, failed: [], subagentCalls: 0 };
  assert(ledger.pending instanceof Map, `newReviewLedger hands noteToolStart and noteToolEnd a ledger whose opened skill calls live in ${typeof ledger.pending}, and .set(), .get() and .delete() exist only on a Map, so no skill call the runner observed would ever be closed`);
  assert(ledger.rawSeen === 0 && ledger.invoked.length === 0 && ledger.failed.length === 0 && ledger.subagentCalls === 0, `newReviewLedger is the state a session's tool stream is judged from, and a ledger that starts with raw events already seen, a skill already invoked or a failed call already listed would pass the review gate for a session that observed none of it`);
  return ledger;
}

function parsedRaw(event) {
  assert(event === undefined || typeof event === "object", `parsedRaw reads event.type and event.line off the entries the runner streamed, and ${JSON.stringify(event)} is a stream entry that is not an object, so its type could not be checked and no tool call inside it would be parsed`);
  assert(event === undefined || event?.type !== "raw" || typeof event.line === "string", `parsedRaw parses ${JSON.stringify(event?.line)} as the raw line the runner forked from the agent process, and a line that is not the agent's own text parses to something carrying no tool events, so a session that did run the review would read as one that did not`);
  if (event?.type !== "raw") return null;
  try {
    return JSON.parse(event.line);
  } catch {
    return null;
  }
}

const resultText = (obj, sep) => {
  assert(obj !== null && typeof obj === "object", `resultText reads the result out of ${JSON.stringify(obj)}, the raw tool event's own record, and a call that is not a record carries no result content for the review gate to read`);
  assert(typeof sep === "string", `resultText joins the tool's text parts with ${JSON.stringify(sep)} into the failure reason the human reads, and a separator that is not text would put its stringified form between them`);
  return (obj.result?.content ?? []).map((c) => c?.text ?? "").join(sep);
};

const TRUSTED_SKILL_ROOT = "/home/agent/.agents/skills";

function loadedFromTrustedRoot(obj) {
  assert(obj !== null && typeof obj === "object", `loadedFromTrustedRoot reads the text of the skill call's result to decide whether it loaded from the trusted skills root, and ${JSON.stringify(obj)} carries no result to read`);
  const text = resultText(obj, "");
  const from = /^Loaded skill '([^']*)' from (\S+?)\/SKILL\.md\./.exec(text);
  assert(from === null || (from[1].length > 0 && from[2].length > 0), `loadedFromTrustedRoot compared the load line's skill ${JSON.stringify(from?.[1])} and path ${JSON.stringify(from?.[2])} against the trusted skills root, and a capture missing either names a skill that was loaded from nowhere`);
  return from !== null && from[2] === `${TRUSTED_SKILL_ROOT}/${from[1]}`;
}

function noteToolStart(ledger, obj) {
  assert(ledger.pending instanceof Map, `noteToolStart opens a skill call in ledger.pending, which noteReviewEvent later asks whether the call it is closing was opened, and a ledger whose pending calls are not a Map would open none of them`);
  assert(obj !== null && typeof obj === "object", `noteToolStart reads the tool the runner started — its name, its call id and, for a skill, the name it loaded — off ${JSON.stringify(obj)}, and an event that is not a record opens no call at all`);
  if (obj.toolName === "subagent") ledger.subagentCalls++;
  if (obj.toolName === "skill") ledger.pending.set(obj.toolCallId, String(obj.args?.name ?? ""));
}

function noteToolEnd(ledger, obj) {
  assert(Array.isArray(ledger.invoked) && Array.isArray(ledger.failed), `noteToolEnd records how a skill call ended in ledger.invoked and ledger.failed, which reviewInvoked and reviewVerdict read back with .includes() and .length, and a ledger without those lists would judge every session as one that never called the review`);
  assert(obj !== null && typeof obj === "object", `noteToolEnd reads the closing tool event for its call id, its error flag and its result text, and ${JSON.stringify(obj)} is not a record carrying any of them`);
  const name = ledger.pending.get(obj.toolCallId);
  ledger.pending.delete(obj.toolCallId);
  if (obj.isError !== true && loadedFromTrustedRoot(obj)) ledger.invoked.push(name);
  else if (name === REVIEW_SKILL) ledger.failed.push(failureReason(obj));
}

export function noteReviewEvent(ledger, event) {
  assert(Number.isInteger(ledger.rawSeen), `noteReviewEvent counts the raw events it sees in ledger.rawSeen, and streamObserved reads that count to decide whether the runner's tool stream was watched at all, where a count that is not a whole number reads a watched session as an unobserved one`);
  assert(ledger.pending instanceof Map, `noteReviewEvent asks ledger.pending whether the tool call it is about to close was opened by a start event, and without a Map there it would close nothing, so no review would be recorded`);
  if (event?.type === "raw") ledger.rawSeen++;
  const obj = parsedRaw(event);
  if (obj?.type === "tool_execution_start") noteToolStart(ledger, obj);
  if (obj?.type === "tool_execution_end" && ledger.pending.has(obj.toolCallId)) noteToolEnd(ledger, obj);
}

function failureReason(obj) {
  assert(obj !== null && typeof obj === "object", `failureReason reads the failed skill call's error flag and its result text to tell the human why the review did not count, and ${JSON.stringify(obj)} carries neither`);
  assert(obj.isError === undefined || typeof obj.isError === "boolean", `failureReason branches on ${JSON.stringify(obj.isError)} to tell an errored call from one that loaded outside the trusted skills root, and a flag that is neither absent nor a boolean would file an errored call under the wrong reason`);
  if (obj.isError !== true) return "the skill loaded from outside the trusted skills root";
  const text = resultText(obj, " ").replace(/\s+/g, " ").trim();
  return `the call errored${text ? `: ${text.slice(0, FAILURE_TEXT_MAX)}` : ""}`;
}

export const reviewInvoked = (ledger) => {
  assert(ledger !== null && typeof ledger === "object", `reviewInvoked is asked whether the runner observed a successful ${REVIEW_SKILL} call, and the ledger it reads arrived as ${JSON.stringify(ledger)}, which holds no record of the session's tool stream`);
  assert(Array.isArray(ledger.invoked), `reviewInvoked asks ledger.invoked whether the review skill was among the calls that succeeded, and .includes() exists only on a list, so a ledger without one cannot answer the review gate at all`);
  return ledger.invoked.includes(REVIEW_SKILL);
};

export const streamObserved = (ledger) => {
  assert(ledger !== null && typeof ledger === "object", `streamObserved is asked whether the runner's tool stream was watched at all, and the ledger it reads arrived as ${JSON.stringify(ledger)}`);
  assert(Number.isInteger(ledger.rawSeen), `streamObserved decides from ${JSON.stringify(ledger.rawSeen)} raw events whether the gate can judge the stream, and a count that is not a whole number compares false, so a session that was watched would stop the night as unobserved`);
  return ledger.rawSeen > 0;
};

export function reviewRefusalDetail(ticket, review = null) {
  assert(ticket === null || Number.isInteger(ticket), `reviewRefusalDetail names the ticket whose commits were not reviewed as #${JSON.stringify(ticket)}, and a ticket that is neither absent nor a whole number is no GitHub issue the refusal can be posted against`);
  assert(review === null || typeof review === "object", `reviewRefusalDetail prints the verdict ${JSON.stringify(review)}'s own reason when the session reported one, and a review that is not a record has no reason to print`);
  if (review?.reason) return `unreviewed [${review.verdict}]: ${review.reason} (#${ticket}; a printed review line does not count)`;
  return `unreviewed: the session for #${ticket} committed but the runner observed no successful \`${REVIEW_SKILL}\` skill call in its tool stream — the review step is required, and a printed review line does not count`;
}

export const PROSE_ONLY_RE = /\.md$/i;

export const proseOnly = (files) => {
  assert(files === null || Array.isArray(files), `proseOnly decides whether a ticket's changed files are all Markdown, and git diff --name-only hands it either a list of paths or nothing at all when the diff could not be read`);
  assert(files === null || files.every((f) => typeof f === "string"), `proseOnly tests each path in ${JSON.stringify(files)} against the Markdown pattern, and a path that is not text would be matched by its stringified form rather than by the file it names`);
  return Array.isArray(files) && files.length > 0 && files.every((f) => PROSE_ONLY_RE.test(f));
};

export function reviewVerdict({ ledger, mode, owedCommits, ownCommits, changedFiles = null }) {
  assert(typeof ledger === "object", `reviewVerdict judges the session from the calls ${JSON.stringify(ledger)} recorded, and a ledger that is not a record has no list of failed calls and no subagent count to read`);
  assert(typeof changedFiles === "object", `reviewVerdict reads changedFiles ${JSON.stringify(changedFiles)} to skip a ticket whose whole change is Markdown prose, and git diff --name-only hands it a list of paths or nothing at all, never a value that is neither`);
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

export const reviewLine = ({ verdict, reason }) => {
  assert(typeof verdict === "string" && verdict.length > 0, `reviewLine prints the verdict ${JSON.stringify(verdict)} the review gate reached, and sessionrecord compares it against the verdicts a session may land on — a verdict that is not a named one would print as a decision nothing accepts`);
  assert(typeof reason === "string" && reason.length > 0, `reviewLine prints the reason ${JSON.stringify(reason)} beside that verdict, and a verdict with no reason would tell the human the session was judged without saying how`);
  return `review: ${verdict} — ${reason}\n`;
};

export const unobservedDetail = (ticket) => {
  assert(ticket === null || Number.isInteger(ticket), `unobservedDetail names the ticket whose stream the gate never received as #${JSON.stringify(ticket)}, and a ticket that is neither absent nor a whole number is no GitHub issue the stop can be read against`);
  assert(ticket === null || ticket > 0, `unobservedDetail stops the night for the ticket numbered ${ticket}, and a ticket number that is not positive is no GitHub issue the run holds`);
  return `unobserved: the session for #${ticket} committed but the runner's tool stream carried no raw events at all — the review gate cannot judge a stream it never received (runner logging misconfigured, or the pi event shape changed), so the night stops instead of parking every ticket as unreviewed`;
};
