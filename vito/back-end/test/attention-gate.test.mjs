import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedRecord } from "./server-fixture.mjs";
import { AttentionGate, createIssueFetcher, MIN_TURN_GAP_MS, IDLE_MS, POLL_MS } from "../src/attention-gate.mjs";

function rig(options = {}) {
  const runsDir = mkdtempSync(join(tmpdir(), "attn-"));
  const clock = { t: Date.parse("2026-11-09T10:30:00Z") };
  const turns = [];
  const gate = new AttentionGate({ runsDir, submit: async (m) => turns.push(m), now: () => clock.t, ...options });
  return { runsDir, clock, turns, gate };
}

test("an idle check with no new item makes no model call", async () => {
  const { runsDir, turns, gate } = rig();
  seedRecord(runsDir, "r1", "running");
  assert.equal(await gate.tick(), false);
  assert.equal(await gate.tick(), false);
  assert.equal(turns.length, 0);
});

test("a run entering failed is reported once", async () => {
  const { runsDir, clock, turns, gate } = rig();
  seedRecord(runsDir, "r1", "running");
  await gate.tick();
  seedRecord(runsDir, "r1", "failed");
  assert.equal(await gate.tick(), true);
  clock.t += MIN_TURN_GAP_MS;
  assert.equal(await gate.tick(), false);
  assert.equal(turns.length, 1);
  assert.match(turns[0], /r1 entered failed/);
});

test("a run idle for 2 hours is reported once", async () => {
  const { runsDir, clock, turns, gate } = rig();
  seedRecord(runsDir, "r1", "running");
  clock.t = Date.parse("2026-11-09T10:00:00Z") + IDLE_MS + 1000;
  assert.equal(await gate.tick(), true);
  clock.t += MIN_TURN_GAP_MS;
  assert.equal(await gate.tick(), false);
  assert.match(turns[0], /idle for 2 hours/);
});

test("a batch of issue changes causes one turn, conditional on the ETag", async () => {
  const calls = [];
  let issues = [{ number: 1, title: "a", labels: [] }];
  const fetchIssues = async ({ etag }) => {
    calls.push(etag);
    if (etag === "e1" && issues.length === 1) return { status: 304 };
    return { status: 200, etag: "e1", issues };
  };
  const { clock, turns, gate } = rig({ fetchIssues });
  assert.equal(await gate.tick(), false);
  issues = [{ number: 1, title: "a", labels: ["bug"] }, { number: 2, title: "b", labels: [] }, { number: 3, title: "c", labels: [] }];
  assert.equal(await gate.tick(), true);
  assert.equal(turns.length, 1);
  assert.match(turns[0], /3 new items/);
  assert.match(turns[0], /relabelled open issue #1/);
  assert.deepEqual(calls, [null, "e1"]);
  clock.t += MIN_TURN_GAP_MS;
  assert.equal(await gate.tick(), false);
});

test("a failing issue fetch is ignored", async () => {
  const { turns, gate } = rig({ fetchIssues: async () => { throw new Error("tls"); } });
  assert.equal(await gate.tick(), false);
  assert.equal(turns.length, 0);
});

test("the cap holds under a burst and the held items go out in one later turn", async () => {
  const { runsDir, clock, turns, gate } = rig();
  await gate.tick();
  for (let i = 0; i < 5; i += 1) {
    seedRecord(runsDir, `f${i}`, "failed");
    clock.t += 1000;
    await gate.tick();
  }
  assert.equal(turns.length, 1);
  clock.t += MIN_TURN_GAP_MS;
  await gate.tick();
  assert.equal(turns.length, 2);
  assert.match(turns[1], /4 new items/);
});

test("start polls every 60 seconds until stopped", async () => {
  const delays = [];
  const timers = [];
  const { gate } = rig({ schedule: (fn, ms) => (delays.push(ms), timers.push(fn), timers.length), cancel: () => {} });
  gate.start();
  await timers[0]();
  assert.deepEqual(delays, [0, POLL_MS]);
  gate.stop();
  await timers[1]();
  assert.equal(timers.length, 2);
});

test("a failed submit keeps the batch for the next allowed turn", async () => {
  let fail = true;
  const sent = [];
  const { runsDir, gate } = rig({ submit: async (m) => { if (fail) throw new Error("down"); sent.push(m); } });
  await gate.tick();
  seedRecord(runsDir, "r1", "review");
  await assert.rejects(gate.tick(), /down/);
  fail = false;
  assert.equal(await gate.tick(), true);
  assert.match(sent[0], /r1 entered review/);
});

test("the issue fetcher sends If-None-Match, drops pull requests and refuses a bad status", async () => {
  const seen = [];
  const answers = [
    { status: 200, headers: { etag: "W/1" }, body: JSON.stringify([{ number: 1, title: "a" }, { number: 2, title: "pr", pull_request: {} }]) },
    { status: 304 },
    { status: 500 },
  ];
  const fetchIssues = createIssueFetcher({ repo: "o/r", token: "t", request: async (req) => (seen.push(req), answers.shift()) });
  assert.deepEqual(await fetchIssues({ etag: null }), { status: 200, etag: "W/1", issues: [{ number: 1, title: "a" }] });
  assert.deepEqual(await fetchIssues({ etag: "W/1" }), { status: 304 });
  await assert.rejects(fetchIssues({ etag: "W/1" }), /500/);
  assert.equal(seen[1].headers["if-none-match"], "W/1");
  assert.equal(seen[0].headers.authorization, "Bearer t");
});

test("a closed issue is not an attention item", async () => {
  const { turns, gate } = rig({ fetchIssues: async () => ({ status: 200, issues: [{ number: 1, title: "a", state: "closed" }] }) });
  await gate.tick();
  assert.equal(turns.length, 0);
});
