import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeGh, fakeRun, runQ, writeNote, fixture, agentSession } from "./afkqueue-helpers.mjs";

const DECLARED = "bin/lib/slice/tpl/Dockerfile.tpl";

function seedDeclaredSet(h) {
  mkdirSync(join(h.dir, ".github", "scripts"), { recursive: true });
  mkdirSync(join(h.dir, "bin", "lib", "slice", "tpl"), { recursive: true });
  writeFileSync(join(h.dir, ".github", "scripts", "human-only-paths.json"), `${JSON.stringify({ paths: [{ path: DECLARED, reason: "the image's Dockerfile template" }] })}\n`);
  writeFileSync(join(h.dir, DECLARED), "FROM node:22-bookworm\n");
  h.git(["add", "-f", ".github/scripts/human-only-paths.json", DECLARED]);
  h.git(["commit", "-q", "-m", "the human-only set"]);
}

const denial = agentSession(
  [
    JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: `echo x > ${DECLARED}` } }] } }),
    JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", isError: true, content: [{ type: "text", text: `cannot create ${DECLARED}: Read-only file system\n` }] } }),
  ].join("\n") + "\n",
);

const ready = (n, title) => ({ number: n, title, labels: ["ready-for-agent"] });

test("#815 a ticket relabeled between the pick and the session start is skipped, the next ticket runs", async () => {
  const h = fixture();
  try {
    const inner = fakeGh({ issues: [ready(1, "a"), ready(2, "b")] });
    const gh = async (args) => (args[1] === "view" && args[2] === "1" ? JSON.stringify({ state: "OPEN", labels: [{ name: "ready-for-human" }] }) : inner(args));
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#2: the work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /#1 no longer ready-for-agent \(labels now: ready-for-human\) — skipped/);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /Ticket #2/);
  } finally {
    h.cleanup();
  }
});

test("#815 a failed label read is fail-soft: one line, the session runs on the last known state", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [ready(1, "a")], failView: [1] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#1: the work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /reading #1's labels failed/);
    assert.equal(prompts.length, 1);
  } finally {
    h.cleanup();
  }
});

test("#815 a relabel during the session is commented, and the gated work still lands", async () => {
  const h = fixture();
  try {
    const issues = [ready(1, "a")];
    const gh = fakeGh({ issues });
    const run = fakeRun(h, [() => {
      issues[0].labels = ["ready-for-human"];
      h.commitStaging("#1: the work");
    }]);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.equal(r.summary.landed, 1);
    assert.match(err, /#1 was relabeled during its session/);
    assert.equal(gh.comments.filter((c) => /labels changed while it worked/.test(c.body)).length, 1);
  } finally {
    h.cleanup();
  }
});

test("#816 a blocked ticket gets one handoff comment first, then the ready-for-human relabel, and stays open", async () => {
  const h = fixture();
  try {
    seedDeclaredSet(h);
    const gh = fakeGh({ issues: [ready(1, "walled")] });
    const run = fakeRun(h, []);
    const { r, err } = await runQ(h, { gh, run, agent: denial });
    assert.equal(r.exitCode, 0, err);
    assert.equal(r.summary.escalated, 1);
    const handoffs = gh.comments.filter((c) => c.body.includes("<!-- afk:needs-human -->"));
    assert.equal(handoffs.length, 1, "exactly one standalone handoff comment");
    assert.match(handoffs[0].body, /Dockerfile\.tpl/);
    assert.deepEqual(gh.edits.map((e) => [e.addLabel, e.removeLabel]), [["ready-for-human", "ready-for-agent"]]);
    const order = gh.calls.map((c) => c.slice(0, 2).join(" "));
    assert.ok(order.indexOf("issue comment") < order.indexOf("issue edit"), "comment before relabel");
    assert.equal(gh.closes.length, 0);
    assert.match(err, /#1 needs a human/);
  } finally {
    h.cleanup();
  }
});

test("#816 a failed handoff comment never blocks the relabel, and a failed relabel is reported", async () => {
  const h = fixture();
  try {
    seedDeclaredSet(h);
    const gh = fakeGh({ issues: [ready(1, "walled")], failComment: [1] });
    const { r, err } = await runQ(h, { gh, run: fakeRun(h, []), agent: denial });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /posting the handoff comment failed/);
    assert.equal(gh.edits.length, 1);
  } finally {
    h.cleanup();
  }
  const h2 = fixture();
  try {
    seedDeclaredSet(h2);
    const gh = fakeGh({ issues: [ready(1, "walled")], failEdit: [1] });
    const { r, err } = await runQ(h2, { gh, run: fakeRun(h2, []), agent: denial });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /the ready-for-human relabel failed/);
    assert.equal(r.summary.escalated, 1, "the comment alone counts");
  } finally {
    h2.cleanup();
  }
});

test("#815 a ticket relabeled after a failed session gets no retry and no failure", async () => {
  const h = fixture();
  try {
    const issues = [ready(1, "a")];
    const gh = fakeGh({ issues });
    let calls = 0;
    const run = async () => {
      calls++;
      issues[0].labels = ["needs-info"];
      throw new Error("session exploded");
    };
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.equal(calls, 1);
    assert.equal(r.summary.failed, 0);
    assert.match(err, /#1 no longer ready-for-agent \(labels now: needs-info\) — skipped/);
  } finally {
    h.cleanup();
  }
});

