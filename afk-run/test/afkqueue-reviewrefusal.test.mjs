/**
 * Seam: afkqueue's review gate (#702) — a ticket session that committed must
 * have a successful `code-review` skill call in the runner's observed stream;
 * printed text never satisfies it. The refusal reuses the failed-session retry
 * path, never lands the unreviewed commits, and parks them when retries run out.
 */
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture, fakeGh, runQ, reviewEvents, rawEvent } from "./afkqueue-helpers.mjs";

const SESSION = { iterations: [{ sessionId: "s1" }] };

function sessionOf({ h, events = [], commit = true }) {
  return async ({ logging }) => {
    for (const event of events) logging.onAgentStreamEvent(event);
    if (commit) h.commitStaging("#1: the work");
    return SESSION;
  };
}

async function runTicket({ events, commit = true, sessionRetries = 0 }) {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    const res = await runQ(h, { gh, run: sessionOf({ h, events, commit }), unreviewed: true, sessionRetries });
    return { ...res, parked: h.rev("afk/parked/1"), staging: h.rev("afk/staging"), main: h.rev("main") };
  } finally {
    h.cleanup();
  }
}

test("#702 a printed /code-review mention does not satisfy the gate — the committed session is refused and its commits parked, never landed", async () => {
  const text = { type: "text", message: "/code-review — review: 0 findings, fixed 0", iteration: 1, timestamp: new Date() };
  const call = { type: "toolCall", name: "bash", formattedArgs: "echo code-review", iteration: 1, timestamp: new Date() };
  const printed = rawEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "{\"type\":\"tool_execution_end\",\"toolName\":\"skill\"}" } });
  const { r, err, parked, staging, main } = await runTicket({ events: [text, call, printed] });
  assert.equal(staging, null, "afk/staging is back at the pre-session tip — the park removed the unreviewed commit from it");
  assert.equal(parked && main !== parked, true, "the parked tip is not main's: the unreviewed commit never landed");
  assert.equal(r.summary.landed, 0);
  assert.equal(r.summary.failed, 1);
  assert.match(err, /review skipped on #1/);
  assert.match(err, /unreviewed commits parked on afk\/parked\/1/);
  assert.ok(parked, "the unreviewed strand sits on a parked ref");
});

test("#702 a genuine successful code-review skill event alongside a commit is accepted and lands", async () => {
  const { r, err } = await runTicket({ events: reviewEvents() });
  assert.equal(r.summary.landed, 1, err);
  assert.equal(r.summary.failed, 0);
  assert.doesNotMatch(err, /review skipped/);
});

test("#702 #713 a session that committed nothing is exempt, with or without stream events", async () => {
  const { r, err } = await runTicket({ events: [], commit: false });
  assert.equal(r.summary.skipped, 1);
  assert.equal(r.summary.failed, 0);
  assert.doesNotMatch(err, /review skipped/);
});

test("#702 a failed code-review call and an unrelated skill call do not satisfy the gate", async () => {
  const failed = await runTicket({ events: reviewEvents("code-review", true) });
  assert.equal(failed.r.summary.failed, 1, "an errored call is not a review");
  const unrelated = await runTicket({ events: reviewEvents("grilling") });
  assert.equal(unrelated.r.summary.failed, 1, "another skill is not the review");
});

test("#702 a retry that only reviews the strand the first attempt committed lands it", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    let attempt = 0;
    const run = async ({ logging }) => {
      attempt++;
      if (attempt === 1) {
        logging.onAgentStreamEvent(rawEvent({ type: "message_update" }));
        h.commitStaging("#1: the work");
      }
      else for (const event of reviewEvents()) logging.onAgentStreamEvent(event);
      return SESSION;
    };
    const { r, err } = await runQ(h, { gh, run, unreviewed: true, sessionRetries: 1 });
    assert.equal(r.summary.landed, 1, err);
    assert.match(err, /review skipped on #1 — retrying the same ticket/);
    assert.equal(h.rev("afk/parked/1"), null);
  } finally {
    h.cleanup();
  }
});

test("#702 the review base is captured per ticket, so a later ticket's prompt never carries an earlier landed ticket's commits", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "first" }, { number: 2, title: "second" }] });
    const prompts = [];
    let n = 0;
    const run = async ({ logging, prompt }) => {
      prompts.push(prompt);
      for (const event of reviewEvents()) logging.onAgentStreamEvent(event);
      h.commitStaging(`#${++n}: the work`);
      return SESSION;
    };
    const { r, err } = await runQ(h, { gh, run, unreviewed: true });
    assert.equal(r.summary.landed, 2, err);
    const bases = prompts.map((p) => p.match(/Review base: ([0-9a-f]{40})/)?.[1]);
    assert.ok(bases[0] && bases[1], "both prompts carry a full sha");
    assert.notEqual(bases[0], bases[1], "ticket 2's base is main after ticket 1 landed, not the night's first base");
  } finally {
    h.cleanup();
  }
});

test("#716 a code-review loaded from the session's own worktree does not satisfy the gate", async () => {
  const { newReviewLedger, noteReviewEvent, reviewInvoked } = await import("../src/sessionrecord.mjs");
  const load = (path) => {
    const ledger = newReviewLedger();
    const raw = (obj) => ({ type: "raw", line: JSON.stringify(obj) });
    noteReviewEvent(ledger, raw({ type: "tool_execution_start", toolCallId: "c", toolName: "skill", args: { name: "code-review" } }));
    noteReviewEvent(ledger, raw({ type: "tool_execution_end", toolCallId: "c", toolName: "skill", isError: false, result: { content: [{ type: "text", text: `Loaded skill 'code-review' from ${path}/SKILL.md. References inside` }] } }));
    return reviewInvoked(ledger);
  };
  assert.equal(load("/home/agent/workspace/.agents/skills/code-review"), false);
  assert.equal(load("/home/agent/.agents/skills/../../workspace/.agents/skills/code-review"), false);
  assert.equal(load("/home/agent/.agents/skills/other"), false);
  assert.equal(load("/home/agent/.agents/skills/code-review"), true);
});

test("#713 a committed session whose stream carried no raw events stops the night as unobserved and parks its commits unlanded", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "first" }, { number: 2, title: "second" }] });
    const { r, err } = await runQ(h, { gh, run: sessionOf({ h }), unreviewed: true, sessionRetries: 2 });
    assert.equal(r.exitCode, 1);
    assert.match(r.stopReason, /unobserved/);
    assert.deepEqual([r.summary.landed, r.summary.failed], [0, 1]);
    assert.match(err, /unobserved: the session for #1/);
    assert.doesNotMatch(err, /review skipped|retrying/);
    assert.ok(h.rev("afk/parked/1"), "the commits are parked, safe");
    assert.notEqual(h.rev("afk/parked/1"), h.rev("main"), "never landed");
    assert.equal(h.rev("afk/parked/2"), null, "the night stopped before ticket 2");
  } finally {
    h.cleanup();
  }
});

test("#713 events present but no review stays unreviewed and the night continues", async () => {
  const { r, err } = await runTicket({ events: [rawEvent({ type: "message_update" })] });
  assert.equal(r.summary.failed, 1);
  assert.match(err, /review skipped on #1/);
  assert.doesNotMatch(err, /unobserved/);
});

function toolEvents(toolName, { isError = false, id = "x1", args = {}, text = "boom" } = {}) {
  const raw = (obj) => rawEvent(obj);
  return [
    raw({ type: "tool_execution_start", toolCallId: id, toolName, args }),
    raw({ type: "tool_execution_end", toolCallId: id, toolName, isError, result: { content: [{ type: "text", text }] } }),
  ];
}

test("#857 an accepted review logs one `review: reviewed` line", async () => {
  const { err } = await runTicket({ events: reviewEvents() });
  assert.equal(err.match(/^review: /gm).length, 1);
  assert.match(err, /^review: reviewed — /m);
});

test("#857 a committed session with no skill call is not-called, and the detail names it", async () => {
  const { err } = await runTicket({ events: [rawEvent({ type: "message_update" })] });
  assert.match(err, /^review: not-called — no `code-review` skill call was observed/m);
});

test("#857 a failed code-review call is call-failed and names the error", async () => {
  const { err } = await runTicket({ events: toolEvents("skill", { isError: true, args: { name: "code-review" }, text: "skill exploded" }) });
  assert.match(err, /^review: call-failed — .*the call errored: skill exploded/m);
});

test("#857 a reviewer subagent instead of the skill is subagent-instead", async () => {
  const { err } = await runTicket({ events: [...toolEvents("subagent", { args: { agent: "reviewer" } }), rawEvent({ type: "message_update" })] });
  assert.match(err, /^review: subagent-instead — .*a subagent does not count/m);
});

test("#857 a session that committed nothing is not-needed and logged as a valid skip", async () => {
  const { r, err } = await runTicket({ events: [rawEvent({ type: "message_update" })], commit: false });
  assert.equal(r.summary.failed, 0);
  assert.match(err, /^review: not-needed — the ticket has no commits since its start tip/m);
});

test("#857 a retry that adds nothing still owes the review for the earlier attempt's commits, and says so", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    let attempt = 0;
    const prompts = [];
    const run = async ({ logging, prompt }) => {
      prompts.push(prompt);
      logging.onAgentStreamEvent(rawEvent({ type: "message_update" }));
      if (++attempt === 1) h.commitStaging("#1: the work");
      return SESSION;
    };
    const { err } = await runQ(h, { gh, run, unreviewed: true, sessionRetries: 1 });
    const lines = err.match(/^review: .*$/gm);
    assert.match(lines[0], /^review: not-called — no `code-review` skill call was observed — call the skill$/);
    assert.match(lines[1], /^review: not-called — .*this session added no commits, but 1 commit\(s\) from an earlier attempt are still unreviewed/);
    assert.match(prompts[1], /unreviewed \[not-called\]: no `code-review` skill call was observed/);
  } finally {
    h.cleanup();
  }
});

test("#857 the night report tallies the review verdicts", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    const res = await runQ(h, { gh, run: sessionOf({ h, events: reviewEvents() }), unreviewed: true });
    assert.ok(res.r);
    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /review verdicts: reviewed 1/);
  } finally {
    h.cleanup();
  }
});
