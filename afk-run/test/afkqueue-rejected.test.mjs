/**
 * a rejected or errored session over empty staging: the retry, the no-progress breaker, the cleanup-path refusal and the quiet sweep end
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  agentSession, ERRORED_SESSION, runQ,
} from "./afkqueue-helpers.mjs";

test("#483 a rejected session with nothing on staging retries the ticket, then trips the no-progress breaker", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = async () => {
      throw new Error("session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 }, "the cleanup path counts the rejection as failed");
    assert.match(err, /AFK run rejected: session exploded/);
    assert.match(err, /retrying the same ticket \(attempt 2 of 3\)/);
    assert.match(out, /stop: 3 sessions in a row made no progress/);
    assert.doesNotMatch(err, /merge-blocked bug/, "nothing is stranded, so nothing is filed");
  } finally {
    h.cleanup();
  }
});

test("#561 a rejected run whose cleanup boundary the gate refuses files the merge-blocked bug with the gate's kind, the rejection kept as the trigger", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const run = async () => {
      h.commitStagingAt("test/templategolden.test.mjs", "#260: the work");
      throw new Error("Agent idle for 600 seconds — no output received");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1, "a rejected run whose cleanup refused still ends the invocation non-zero");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(err, /AFK run rejected: Agent idle for 600 seconds/);
    assert.match(err, /this session's own commits touch the refused path\(s\): test\/templategolden\.test\.mjs — evidence, not blame/, "the fixture proves the refused path is the session's own commit");
    assert.match(out, /stop: sync refused \(capability\) — this session's commits cannot land/, "#699: its own doing stops through the refusal budget");
    assert.match(out, /stranded 1 · bug #400 filed/, "the exit hook files the merge-blocked bug — never a silent strand");
    assert.equal(gh.creates.length, 1, "exactly one merge-blocked bug");
    assert.match(gh.creates[0].title, /AFK cannot merge afk\/staging to main — capability/, "the title names the gate, not unknown");
    assert.ok(gh.creates[0].labels.includes("ready-for-human"), "an image-pin refusal is the human's edit, never a session's");
    assert.match(gh.creates[0].body, /classified reason: capability/);
    assert.doesNotMatch(gh.creates[0].body, /classified reason: unknown/, "the gate kind replaces the unknown classification");
    assert.match(gh.creates[0].body, /trigger: run rejected: Agent idle for 600 seconds/, "the rejection stays readable as the trigger");
    assert.notEqual(h.rev(BRANCH), null, "the commits stay on staging for the next invocation");
  } finally {
    h.cleanup();
  }
});

test("#483 an errored final turn over an empty staging branch fails through the cleanup path, never a refusal", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = fakeRun(h, [() => {}], [], { iterations: [{ sessionId: "s1" }] });
    const { r, err } = await runQ(h, { gh, run, agent: agentSession(ERRORED_SESSION) });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(err, /final model turn errored \(model exploded\)/);
    assert.doesNotMatch(err, /refused/, "an empty boundary is nothing-to-sync, never a refusal");
  } finally {
    h.cleanup();
  }
});

test("#483 drained-queue repair: a tracker query failure ends the sweep quietly and the invocation still ends normally", async () => {
  const h = fixture();
  try {
    let listCalls = 0;
    const flaky = async (args) => {
      if (args[0] === "issue" && args[1] === "list" && ++listCalls > 3) throw new Error("gh: flake");
      return fakeGh({ issues: [{ number: 260, title: "a" }] })(args);
    };
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, out, err } = await runQ(h, { gh: flaky, run });
    assert.equal(r.exitCode, 0);
    assert.match(err, /could not query the tracker \(gh: flake\) — the invocation ends normally/);
    assert.match(out, /stop: no unblocked, untried ticket/);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});
