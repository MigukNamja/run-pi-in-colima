/**
 * AFK_MAX_MINUTES: the time budget ends the invocation between sessions, after a failure, before an absorb, and falls back on junk
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  runQ,
} from "./afkqueue-helpers.mjs";

test("#581 AFK_MAX_MINUTES: a budget that expires between sessions ends the invocation cleanly, before the next session", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const prompts = [];
    let clock = 1_000_000;
    const run = fakeRun(h, [
      (p) => {
        clock += 61_000;
        h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`);
      },
    ], prompts);
    const { r, out } = await runQ(h, { gh, run, maxMinutes: 1, now: () => clock });
    assert.equal(r.exitCode, 0, "a budget stop is a natural end, not a refusal");
    assert.equal(prompts.length, 1, "the second session never starts once the budget is spent");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the session that ran still landed and closed");
    assert.match(out, /stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)/);
    assert.doesNotMatch(out, /stranded/, "nothing was refused — the budget is not the strand piece");
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES: expiry after a failed session stops before the retry it had queued", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    let clock = 0;
    const run = async ({ prompt }) => {
      prompts.push(prompt);
      clock += 61_000;
      throw new Error("model exploded");
    };
    const { r, out } = await runQ(h, { gh, run, maxMinutes: 1, now: () => clock, sessionRetries: 2 });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 1, "the queued retry never spends a session past the budget");
    assert.match(out, /stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)/);
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES: expiry stops the loop before an absorb session", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    let calls = 0;
    const now = () => (calls++ === 0 ? 0 : 2 * 60_000);
    const { r, out } = await runQ(h, { gh, run, maxMinutes: 1, now });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 0, "the pending absorb session never starts");
    assert.match(out, /stop: AFK_MAX_MINUTES budget reached \(1 min this invocation\)/);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES: an invalid value is named at startup and falls back to the documented default", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, out, err } = await runQ(h, { gh, run, minutesEnv: "ten" });
    assert.equal(r.exitCode, 0);
    assert.match(err, /^AFK queue: AFK_MAX_MINUTES=ten is not a non-negative integer — using the default 720 minutes$/m);
    assert.match(out, /stop: no unblocked, untried ticket/, "the fallback budget does not stop a queue that drains");
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_MINUTES=0 disables the budget", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const prompts = [];
    let clock = 0;
    const run = fakeRun(h, [
      (p) => {
        clock += 10 * 60 * 60 * 1000;
        h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`);
      },
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, minutesEnv: "0", now: () => clock });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 2, "0 means unbounded — the whole queue still runs");
    assert.doesNotMatch(out, /AFK_MAX_MINUTES budget reached/);
    assert.doesNotMatch(err, /is not a non-negative integer/, "0 is a valid value");
  } finally {
    h.cleanup();
  }
});
