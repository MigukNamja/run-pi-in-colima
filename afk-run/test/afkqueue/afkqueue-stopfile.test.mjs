/**
 * Seam: the AFK stop file (#855) — `.sandcastle/afk.stop` makes the queue finish the ticket in flight and start no further session; a file already present at launch refuses the run.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { earlyAction } from "../../src/afkq/afkq-actions.mjs";
import { fixture, fakeGh, fakeRun, runQ, greenGate } from "./afkqueue-helpers.mjs";

const STOP = ".sandcastle/afk.stop";
const touch = (h) => writeFileSync(join(h.dir, STOP), "");

test("#855: a stop file written during a ticket lets that ticket land and close, starts no further session, exits 0 and is consumed", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const prompts = [];
    const run = fakeRun(h, [(p) => { touch(h); h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`); }], prompts);
    const { r, out } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0);
    assert.equal(prompts.length, 1, "no second ticket session");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the ticket in flight still closed on its landing");
    assert.match(out, /stop file \.sandcastle\/afk\.stop present/);
    assert.match(out, /not started — the stop file/);
    assert.equal(existsSync(join(h.dir, STOP)), false, "the run consumed the file");
  } finally {
    h.cleanup();
  }
});

test("#855: a stop file present at launch refuses with exit 1, runs no session and leaves the file in place", async () => {
  const h = fixture();
  try {
    touch(h);
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    const { r, err } = await runQ(h, { gh, run: fakeRun(h, [], prompts) });
    assert.equal(r.exitCode, 1);
    assert.equal(prompts.length, 0);
    assert.match(err, /AFK run refused: \.sandcastle\/afk\.stop exists — remove it \(rm \.sandcastle\/afk\.stop\) to start/);
    assert.equal(existsSync(join(h.dir, STOP)), true, "never silently deleted");
    assert.equal(gh.calls.length, 0, "the tracker was never queried");
  } finally {
    h.cleanup();
  }
});

test("#855: owed work (resync, retry, absorb) is ordered before the stop file; the stop is ordered before the next ticket budget", () => {
  const h = fixture();
  try {
    touch(h);
    const base = () => ({ startedAt: 0, tickets: 0, resyncPending: false, retryAction: null, pendingAbsorb: false, repairPending: false });
    const args = (state) => ({ state, maxTickets: 0, maxMinutes: 0, floor: { secs: 0 }, now: () => 0, root: h.dir });
    assert.equal(earlyAction(args({ ...base(), resyncPending: true })).mode, "resync");
    assert.deepEqual(earlyAction(args({ ...base(), retryAction: { mode: "ticket" } })), { mode: "ticket" });
    assert.equal(earlyAction(args({ ...base(), pendingAbsorb: true })).mode, "absorb");
    const stop = earlyAction(args(base()));
    assert.equal(stop.stopKind, "stopfile");
    assert.equal(stop.exitCode, 0);
  } finally {
    h.cleanup();
  }
});

test("#855: without the file the run says nothing about a stop file", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [() => h.commitStaging("#260: work")]);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0);
    assert.doesNotMatch(out + err, /stop file|afk\.stop/);
  } finally {
    h.cleanup();
  }
});

test("#855: a stop file that meets another stop at the same boundary is still consumed, so the next launch is not refused", async () => {
  const h = fixture();
  try {
    let t = 0;
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }] });
    const run = fakeRun(h, [() => { touch(h); t += 120_000; h.commitStaging("#260: work"); }]);
    const { r, out } = await runQ(h, { gh, run, suiteGate: greenGate, maxMinutes: 1, now: () => t });
    assert.equal(r.exitCode, 0);
    assert.match(out, /AFK_MAX_MINUTES budget reached/, "the deadline won the boundary");
    assert.equal(existsSync(join(h.dir, STOP)), false, "the stop file was consumed anyway");
  } finally {
    h.cleanup();
  }
});
