/**
 * session retries: one failure retried, exhaustion skipped, refusals non-terminal until three, the configured backoff waited
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fixture, fakeGh, runQ,
} from "./afkqueue-helpers.mjs";

test("#579 a ticket session that fails once is retried and the queue keeps landing", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }, { number: 501, title: "b" }] });
    const prompts = [];
    let call = 0;
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      call++;
      if (call === 1) throw new Error("docker release failed (upstream #1048)");
      if (call === 2) h.commitStaging("#500: work");
      if (call === 3) h.commitStaging("#501: work");
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r, err } = await runQ(h, { gh, run, sessionRetries: 2 });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "a retried ticket lands and the next one lands too");
    assert.match(err, /AFK run rejected: docker release failed/);
    assert.match(err, /retrying the same ticket \(attempt 2 of 3\)/);
    assert.equal(prompts.length, 3);
    assert.match(prompts[1], /Ticket #500/, "the retry re-serves the same ticket, not the next one");
    assert.deepEqual(gh.closes.map((c) => c.number), [500, 501]);
  } finally {
    h.cleanup();
  }
});

test("#579 a ticket whose retries are exhausted is skipped and the next ticket still lands", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }, { number: 501, title: "b" }] });
    const prompts = [];
    let call = 0;
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      call++;
      if (call <= 2) throw new Error("the model gateway is down");
      h.commitStaging("#501: work");
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r, out, err } = await runQ(h, { gh, run, sessionRetries: 1 });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 1 }, "the skipped ticket is the one failure; the next ticket lands");
    assert.match(err, /retrying the same ticket \(attempt 2 of 2\)/);
    assert.match(err, /#500 — it stays open; the queue moves on/);
    assert.match(out, /stop: no unblocked, untried ticket/);
    assert.deepEqual(gh.closes.map((c) => c.number), [501], "the failed ticket stays open; the landed one closes");
  } finally {
    h.cleanup();
  }
});

test("#579 a gate refusal no longer ends the invocation while tickets remain", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }, { number: 501, title: "b" }] });
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["false"], timeoutSecs: 5 };
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      const call = prompts.length;
      if (call === 1) h.commitStaging("#500: work");
      if (call === 2) gate.testArgv = ["true"];
      if (call === 3) h.commitStaging("#501: work");
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 0, err);
    assert.equal(prompts.length, 3, "the repair session ran, the landing was retried, then the queue picked the next ticket");
    assert.match(prompts[1], /repair session/, "the red gate spends exactly one repair session");
    assert.match(prompts[2], /Ticket #501/, "the queue keeps moving after the gate refusal");
    assert.deepEqual(gh.closes.map((c) => c.number).sort(), [500, 501], "both tickets' work landed and both are closed");
    assert.match(out, /stop: no unblocked, untried ticket/, "the invocation ends when the queue drains, not at the first refusal");
  } finally {
    h.cleanup();
  }
});

test("#579/#879 a refusal that cannot park once the repair budget is spent stops the invocation with the strand preserved", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }, { number: 501, title: "b" }, { number: 502, title: "c" }, { number: 503, title: "d" }] });
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["false"], timeoutSecs: 5 };
    const prompts = [];
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      const call = prompts.length;
      if (call !== 2) h.commitStaging(`#${500 + call - (call > 2 ? 1 : 0)}: work`);
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r, out } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 1, "the unparkable spent-budget refusal ends the invocation");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.ok(prompts.length < 4, "no further ticket starts once the park declined");
    assert.match(out, /stop: sync refused \(suite\) — #500's repair budget is spent and parking declined/);
    assert.match(out, /stranded [1-9]/, "the commits are preserved on the staging branch");
  } finally {
    h.cleanup();
  }
});

test("#579 the retry waits the configured backoff", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 500, title: "a" }] });
    const slept = [];
    let call = 0;
    const run = async () => {
      call++;
      if (call === 1) throw new Error("transient");
      h.commitStaging("#500: work");
      return { iterations: [{ sessionId: `s${call}` }] };
    };
    const { r } = await runQ(h, { gh, run, retryBackoffMs: 250, sleep: async (ms) => slept.push(ms) });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(slept, [250], "one retry waits exactly the configured backoff");
  } finally {
    h.cleanup();
  }
});
