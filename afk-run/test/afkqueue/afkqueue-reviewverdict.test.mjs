/**
 * Seam: the review verdict (#857) — every committed or exempt ticket session
 * logs one `review: <verdict> — <reason>` line, and a refusal carries the
 * verdict into its detail, the retry prompt and the night report.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, fakeGh, runQ, reviewEvents, rawEvent } from "./afkqueue-helpers.mjs";

const SESSION = { iterations: [{ sessionId: "s1" }] };

function sessionOf({ h, events = [], commit = true }) {
  return async ({ logging }) => {
    for (const event of events) logging.onAgentStreamEvent(event);
    if (commit) h.commitStaging("#1: the work");
    return SESSION;
  };
}

async function runTicket({ events, commit = true }) {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    return await runQ(h, { gh, run: sessionOf({ h, events, commit }), unreviewed: true, sessionRetries: 0 });
  } finally {
    h.cleanup();
  }
}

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
    assert.match(report, /^- review verdicts: reviewed 1$/m);
  } finally {
    h.cleanup();
  }
});

async function retried(events) {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    const prompts = [];
    let attempt = 0;
    const run = async ({ logging, prompt }) => {
      prompts.push(prompt);
      if (++attempt === 1) {
        for (const event of events) logging.onAgentStreamEvent(event);
        h.commitStaging("#1: the work");
      }
      return SESSION;
    };
    const res = await runQ(h, { gh, run, unreviewed: true, sessionRetries: 1 });
    return { ...res, prompts };
  } finally {
    h.cleanup();
  }
}

test("#857 the retry prompt quotes the call-failed and subagent-instead reasons", async () => {
  const failed = await retried(toolEvents("skill", { isError: true, args: { name: "code-review" }, text: "skill exploded" }));
  assert.match(failed.prompts[1], /unreviewed \[call-failed\]: .*the call errored: skill exploded/);
  const sub = await retried([...toolEvents("subagent", { args: { agent: "reviewer" } }), rawEvent({ type: "message_update" })]);
  assert.match(sub.prompts[1], /unreviewed \[subagent-instead\]: a subagent was used but a subagent does not count/);
});

test("#866 a session whose commits touch only Markdown owes no review, and that is logged as not-needed, never a failure", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    h.commitStagingAt(".gitignore", "seed", "bin/\n.sandcastle/\n");
    const run = async ({ logging }) => {
      logging.onAgentStreamEvent(rawEvent({ type: "message_update" }));
      h.commitStagingAt("notes.md", "#1: prose", "words\n");
      return SESSION;
    };
    const { r, err } = await runQ(h, { gh, run, unreviewed: true, sessionRetries: 0 });
    assert.equal(r.summary.failed, 0);
    assert.match(err, /^review: not-needed — .*all Markdown prose/m);
    assert.doesNotMatch(err, /unreviewed/);
  } finally {
    h.cleanup();
  }
});

test("#866 Markdown plus code still owes the review, and a call error stays call-failed", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "the ticket" }] });
    const run = async ({ logging }) => {
      for (const e of toolEvents("skill", { isError: true, args: { name: "code-review" }, text: "skill exploded" })) logging.onAgentStreamEvent(e);
      h.commitStagingAt("notes.md", "#1: prose", "words\n");
      h.commitStagingAt("mod.mjs", "#1: code", "export const x = 1;\n");
      return SESSION;
    };
    const { err } = await runQ(h, { gh, run, unreviewed: true, sessionRetries: 0 });
    assert.match(err, /^review: call-failed — .*skill exploded/m);
  } finally {
    h.cleanup();
  }
});
