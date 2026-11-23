/**
 * AFK_MAX_TICKETS: the cap bounds ticket sessions per invocation, the default it feeds, and the junk values it names or falls back on
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fixture, fakeGh, fakeRun, runQ,
} from "./afkqueue-helpers.mjs";

test("#260 AFK_MAX_TICKETS: the cap bounds ticket sessions per invocation; natural end, exit 0", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }, { number: 262, title: "c" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const { r, out } = await runQ(h, { gh, run, maxTickets: 2 });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(out, /stop: AFK_MAX_TICKETS reached \(2 ticket sessions this invocation\)/);
    assert.equal(prompts.length, 2, "no session is spawned past the cap");
    assert.deepEqual(gh.closes.map((c) => c.number), [260, 261]);
  } finally {
    h.cleanup();
  }
});

test("#260 AFK_MAX_TICKETS: the env var feeds the default (0 = unlimited), a junk value falls back", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, out } = await runQ(h, { gh, run, env: "1" });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "the env cap stopped the second ticket");
    assert.match(out, /AFK_MAX_TICKETS reached \(1 ticket session this invocation\)/);
    const gh2 = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run2 = fakeRun(h, [() => {}]);
    const { r: r2 } = await runQ(h, { gh: gh2, run: run2, env: "garbage" });
    assert.equal(r2.exitCode, 0, "a junk value falls back to the built-in default and the loop still works");
    const gh3 = fakeGh({ issues: [{ number: 262, title: "a" }, { number: 263, title: "b" }] });
    const run3 = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r: r3, out: out3 } = await runQ(h, { gh: gh3, run: run3, env: "1e3" });
    assert.equal(r3.exitCode, 0);
    assert.deepEqual(r3.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "`1e3` is not a plain non-negative integer — it falls back to 10 instead of truncating to one session");
    assert.match(out3, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_TICKETS: a value that is not a plain non-negative integer is named at startup and means unlimited", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const { r, out, err } = await runQ(h, { gh, run, env: "1e3" });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "an invalid value removes no cap — both tickets ran");
    assert.match(err, /^AFK queue: AFK_MAX_TICKETS=1e3 is not a non-negative integer — treating this invocation as unlimited$/m);
    assert.doesNotMatch(out, /AFK_MAX_TICKETS reached/, "no cap is claimed to have been reached");
    assert.equal(prompts.length, 2, "unlimited really is unlimited");
    assert.match(out, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#581 AFK_MAX_TICKETS: a valid cap and an unset one warn nothing", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, err } = await runQ(h, { gh, run, env: "1" });
    assert.equal(r.exitCode, 0);
    assert.doesNotMatch(err, /is not a non-negative integer/, "a valid value is never named as invalid");
    const gh2 = fakeGh({ issues: [{ number: 262, title: "a" }] });
    const run2 = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r: r2, err: err2 } = await runQ(h, { gh: gh2, run: run2 });
    assert.equal(r2.exitCode, 0);
    assert.doesNotMatch(err2, /is not a non-negative integer/, "unset is the documented unlimited default, not a typo");
  } finally {
    h.cleanup();
  }
});
