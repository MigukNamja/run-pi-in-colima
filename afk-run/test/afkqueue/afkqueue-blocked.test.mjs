/**
 * Seam: afkqueue's write-denial classification (#698) — a session whose write
 * to a declared human-only path was refused is a BLOCKED ticket, never a
 * failed or rejected one. The evidence is the session transcript's toolResult
 * (plus, for a run that rejected before the transcript was readable, the
 * attempted call itself). The ticket stays open, the queue picks the next one,
 * and the summary counts a skip.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, fakeGh, fakeRun, agentSession, runQ, HEALTHY_SESSION } from "./afkqueue-helpers.mjs";

const DECLARED = "bin/lib/slice/tpl/Dockerfile.tpl";

function seedDeclaredSet(h) {
  mkdirSync(join(h.dir, ".github", "scripts"), { recursive: true });
  mkdirSync(join(h.dir, "bin", "lib", "slice", "tpl"), { recursive: true });
  writeFileSync(join(h.dir, ".github", "scripts", "human-only-paths.json"), `${JSON.stringify({ paths: [{ path: DECLARED, reason: "the image's Dockerfile template" }] }, null, 2)}\n`);
  writeFileSync(join(h.dir, DECLARED), "FROM node:22-bookworm\n");
  h.git(["add", "-f", ".github/scripts/human-only-paths.json", DECLARED]);
  h.git(["commit", "-q", "-m", "the human-only set"]);
}

const denialSession = (path = `/home/agent/workspace/${DECLARED}`) =>
  agentSession(
    [
      JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: `echo x > ${DECLARED}` } }] } }),
      JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", isError: true, content: [{ type: "text", text: `sh: 1: cannot create ${path}: Read-only file system\n` }] } }),
    ].join("\n") + "\n",
  );

test("#698: a denied write is a blocked ticket — skipped, never failed, the issue stays open and the queue moves on", async () => {
  const h = fixture();
  try {
    seedDeclaredSet(h);
    const gh = fakeGh({ issues: [{ number: 1, title: "blocked by the wall" }, { number: 2, title: "the next ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [], prompts);
    const { r, out, err } = await runQ(h, { gh, run, agent: denialSession() });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 2, absorbed: 0, failed: 0, escalated: 2 }, "a denied write counts as a skip, never a failure");
    assert.match(err, /AFK queue: #1 blocked — a write to the human-only path `bin\/lib\/slice\/tpl\/Dockerfile\.tpl` was refused/);
    assert.match(err, /the human-only image path set \(\.github\/scripts\/human-only-paths\.json\) is mounted read-only/);
    assert.match(err, /human-only-paths\.json/, "the refusal names the set that declared the path");
    assert.doesNotMatch(err, /AFK run rejected|failed/, "a blocked ticket is never reported as a rejection or a failure");
    assert.equal(gh.closes.length, 0, "a blocked ticket is never closed");
    assert.equal(prompts.length, 2, "the queue picked the next ticket after the blocked one");
    assert.match(prompts[1], /\*\*Ticket #2: the next ticket\*\*/, "and it is the next one, not a retry of the blocked ticket");
  } finally {
    h.cleanup();
  }
});

test("#698: a worktree without the declared set (a scaffolded repo) never invents a denial — ordinary failure classification stands", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 1, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [], prompts);
    const { r, err } = await runQ(h, { gh, run, agent: denialSession() });
    assert.deepEqual(r.summary, { landed: 0, skipped: 1, absorbed: 0, failed: 0, escalated: 1 }, "no set, no lock claim: the empty session skips on the no-commit path");
    assert.doesNotMatch(err, /blocked — a write to the human-only path/);
  } finally {
    h.cleanup();
  }
});

test("#698: a rejected session whose write the wall stopped is blocked, not failed", async () => {
  const h = fixture();
  try {
    seedDeclaredSet(h);
    const gh = fakeGh({ issues: [{ number: 7, title: "hits the wall then goes silent" }] });
    const run = async ({ logging }) => {
      logging.onAgentStreamEvent({ type: "toolCall", name: "bash", formattedArgs: `printf x > ${DECLARED}` });
      throw new Error("Agent idle for 600 seconds — no output received");
    };
    const { r, out, err } = await runQ(h, { gh, run, agent: agentSession(HEALTHY_SESSION) });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 1, absorbed: 0, failed: 0, escalated: 1 });
    assert.match(err, /#7 blocked — a write to the human-only path `bin\/lib\/slice\/tpl\/Dockerfile\.tpl` was refused/);
    assert.doesNotMatch(err, /AFK run rejected/, "the rejection is superseded: the mount made that write impossible");
    assert.match(out, /skipped 1 · absorbed 0 · failed 0/);
  } finally {
    h.cleanup();
  }
});

test("#698: an unrelated rejection still fails — the denial evidence is the write, never the idle timeout", async () => {
  const h = fixture();
  try {
    seedDeclaredSet(h);
    const gh = fakeGh({ issues: [{ number: 8, title: "a" }] });
    const run = async ({ logging }) => {
      logging.onAgentStreamEvent({ type: "toolCall", name: "bash", formattedArgs: "cat bin/lib/slice/tpl/Dockerfile.tpl" });
      throw new Error("Agent idle for 600 seconds — no output received");
    };
    const { r, err } = await runQ(h, { gh, run, agent: agentSession(HEALTHY_SESSION) });
    assert.equal(r.exitCode, 0, "one exhausted ticket is not a run-level fault (#715)");
    assert.equal(r.summary.failed, 1, "reading a declared path is not a denial; the rejection keeps its classification");
    assert.match(err, /AFK run rejected: Agent idle for 600 seconds/);
    assert.doesNotMatch(err, /#8 blocked/);
  } finally {
    h.cleanup();
  }
});

test("#698: a session that hit the wall and still landed its work is judged on the work, never skipped for the earlier refusal", async () => {
  const h = fixture();
  try {
    seedDeclaredSet(h);
    const gh = fakeGh({ issues: [{ number: 9, title: "hits the wall, then works around it legitimately" }] });
    const run = fakeRun(h, [() => h.commitStaging("#9: the work that was actually possible")]);
    const { r, out, err } = await runQ(h, { gh, run, agent: denialSession() });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "the commits are the evidence: a recovered session is not a blocked ticket");
    assert.doesNotMatch(err, /#9 blocked/);
    assert.match(out, /AFK✔ #9 closed on merge/);
  } finally {
    h.cleanup();
  }
});

test("#698: a rejection that is not the session going silent keeps its failure — an attempted write is not proof the wall fired", async () => {
  const h = fixture();
  try {
    seedDeclaredSet(h);
    const gh = fakeGh({ issues: [{ number: 10, title: "a" }] });
    const run = async ({ logging }) => {
      logging.onAgentStreamEvent({ type: "toolCall", name: "bash", formattedArgs: `printf x > ${DECLARED}` });
      throw new Error("provider authentication failed");
    };
    const { r, err } = await runQ(h, { gh, run, agent: agentSession(HEALTHY_SESSION) });
    assert.equal(r.exitCode, 0, "one exhausted ticket is not a run-level fault (#715)");
    assert.equal(r.summary.failed, 1, "an auth/transport rejection is an infrastructure failure, never a blocked ticket");
    assert.match(err, /AFK run rejected: provider authentication failed/);
    assert.doesNotMatch(err, /#10 blocked/);
  } finally {
    h.cleanup();
  }
});
