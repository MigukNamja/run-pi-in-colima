import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, fakeGh, fakeRun, runQ, writeNote } from "./afkqueue-helpers.mjs";
import { escalateTicket, escalationComment, parseHandoffNote } from "../../src/afkq/afkq-escalate.mjs";
import { failedSessionOutcome } from "../../src/afkq/afkq-outcomes.mjs";

const ready = (n, title) => ({ number: n, title, labels: ["ready-for-agent"] });

test("#816 a session that commits nothing, with no blocked marker, escalates", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [ready(1, "empty")] });
    const { r, err } = await runQ(h, { gh, run: fakeRun(h, []) });
    assert.equal(r.exitCode, 0, err);
    assert.equal(r.summary.escalated, 1);
    assert.match(gh.comments[0].body, /committed nothing/);
    assert.deepEqual(gh.edits.map((e) => e.addLabel), ["ready-for-human"]);
  } finally {
    h.cleanup();
  }
});

test("#816 a ticket that exhausts retries on an ordinary failure is not escalated", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [ready(1, "a")] });
    const run = async () => {
      throw new Error("session exploded");
    };
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.equal(r.summary.failed, 1);
    assert.equal(gh.edits.length, 0);
    assert.equal(gh.comments.length, 0);
  } finally {
    h.cleanup();
  }
});

test("#816 a blocked note's Why and Next steps become the comment, with the hand-back command", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [ready(1, "decide")] });
    const run = fakeRun(h, [() => writeNote(h, 1, "Why: the schema choice is yours.\nNext steps:\n1. Pick the schema.\n2. Edit docs/a.md.\n")]);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    const handoffs = gh.comments.filter((c) => c.body.includes("afk:needs-human"));
    assert.equal(handoffs.length, 1);
    assert.match(handoffs[0].body, /\*\*Why:\*\* the schema choice is yours\./);
    assert.match(handoffs[0].body, /1\. Pick the schema\.\n2\. Edit docs\/a\.md\./);
    assert.match(handoffs[0].body, /gh issue edit 1 --add-label ready-for-agent --remove-label ready-for-human/);
  } finally {
    h.cleanup();
  }
});


function unitState() {
  const lines = [];
  return { state: { tried: new Set() }, summary: { landed: 0 }, lines, errOut: { lines, write: lines.push.bind(lines) } };
}

test("#816 escalateTicket is idempotent: an existing marker comment and a finished swap post and edit nothing", async () => {
  const { state, summary, errOut } = unitState();
  const calls = [];
  const gh = async (args) => {
    calls.push(args.slice(0, 2).join(" "));
    if (args[1] === "view") return JSON.stringify({ labels: [{ name: "ready-for-human" }], comments: [{ body: "<!-- afk:needs-human -->\nx" }] });
    throw new Error("unexpected write");
  };
  await escalateTicket({ gh, ticket: 5, why: "w", tried: "t", outboxDir: "/nonexistent", errOut, state, summary });
  assert.deepEqual(calls, ["issue view"]);
  assert.equal(summary.escalated, undefined);
});

test("#816 a failed label read never posts the handoff twice for one ticket", async () => {
  const { state, summary, errOut } = unitState();
  const posted = [];
  const gh = async (args) => {
    if (args[1] === "view") throw new Error("flaky");
    if (args[1] === "comment") posted.push(args);
    return "";
  };
  await escalateTicket({ gh, ticket: 5, why: "w", tried: "t", outboxDir: "/nonexistent", errOut, state, summary });
  await escalateTicket({ gh, ticket: 5, why: "w", tried: "t", outboxDir: "/nonexistent", errOut, state, summary });
  assert.equal(posted.length, 1);
  assert.equal(summary.escalated, 1, "one ticket counts once");
});

test("#816 a failed swap still comments, and a comment-only escalation counts", async () => {
  const { state, summary, errOut } = unitState();
  const gh = async (args) => {
    if (args[1] === "view") return JSON.stringify({ labels: [{ name: "ready-for-agent" }], comments: [] });
    if (args[1] === "edit") throw new Error("edit refused");
    return "";
  };
  await escalateTicket({ gh, ticket: 5, why: "w", tried: "t", outboxDir: "/nonexistent", errOut, state, summary });
  assert.equal(summary.escalated, 1);
  assert.match(errOut.lines.join(""), /relabel failed/);
});

test("#816 a note without Why or Next steps falls back to the runner's classification and generic steps", () => {
  const body = escalationComment({ ticket: 9, why: "the session committed nothing", tried: "no commits", note: "just prose" });
  assert.match(body, /\*\*Why:\*\* the session committed nothing/);
  assert.match(body, /1\. Read the ticket/);
  assert.equal(parseHandoffNote("Next steps:\n1. a\n2. b\n3. c\n4. d\n").steps.length, 3);
});

test("#816 only a ticket-own failure kind escalates on exhausted retries: unreviewed does, anything else does not", async () => {
  for (const [kind, expected] of [["unreviewed", 1], [null, 0], ["watchdog", 0]]) {
    const calls = [];
    const escalate = calls.push.bind(calls);
    const state = { retryAttempts: 3, consecutiveFailures: 0, tried: new Set(), ticketStartTip: null };
    await failedSessionOutcome({
      action: { mode: "ticket", pick: { issue: { number: 7 } } }, state, summary: { failed: 0 }, syncArgs: { repoRoot: "/nonexistent" },
      errOut: { write() {} }, stopReason: "x", detail: "d", startTip: null, sessionRetries: 3, retryBackoffMs: 0, sleep: async () => {}, kind, escalate,
    }).catch(() => {});
    assert.equal(calls.length, expected, String(kind));
  }
});
