import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LADDER_SRC, sleep, waitFor, herdrladderHarness, isRelease, reportsFor, seqOf } from "./herdrladder-fixture.mjs";
const LIVE_MODULE = resolve(import.meta.dirname, "..", "..", ".sandcastle", "herdr", "herdr-ladder.mjs");

const SIGNAL3_TRACE = [
  ["tier-t0", "fallback"],
  ["t0-reports", 1],
  ["t0-idle", true],
  ["t0-agent", true],
  ["t0-seq-scale", true],
  ["broker-silent", 0],
  ["working-report", true],
  ["after-count", 2],
  ["after-working", true],
  ["seq-increases", true],
  ["no-recovery", "fallback"],
  ["broker-released", 1],
  ["fallback-released", 1],
  ["poll-cleared", 2],
];

test("shipped module exists live, byte-identical to the herdr folder source", () => {
  assert.ok(readFileSync(LIVE_MODULE).equals(readFileSync(LADDER_SRC)), "the live .sandcastle copy must be herdr/src/herdr/herdr-ladder.mjs's exact bytes");
});

test("§5.1 tier sources: the broker keeps custom:pi-colima; the fallback is the RENAMED Wiring 1 source", async () => {
  const mod = await import(LADDER_SRC);
  assert.equal(mod.BROKER_SOURCE, "custom:pi-colima");
  assert.equal(mod.FALLBACK_SOURCE, "custom:pi-colima-fallback");
});

test("§5.2 signal 3: no broker → the fallback runs from t0 under the renamed source; recovery is impossible; teardown releases BOTH sources", async () => {
  const h = herdrladderHarness();
  const trace = [];
  try {
    const mod = await import(LADDER_SRC);
    const ladder = mod.startHerdrLadder(h.opts({ broker: undefined }));
    trace.push(["tier-t0", ladder.tier()]);
    const reports = reportsFor(h.events, mod.FALLBACK_SOURCE);
    trace.push(["t0-reports", reports.length]);
    trace.push(["t0-idle", /--state idle/.test(reports[0])]);
    trace.push(["t0-agent", /--agent pi/.test(reports[0])]);
    trace.push(["t0-seq-scale", seqOf(reports[0]) > 1e12]);
    trace.push(["broker-silent", reportsFor(h.events, mod.BROKER_SOURCE).length]);
    h.setWorking(true);
    trace.push(["working-report", Boolean(await waitFor(() => reportsFor(h.events, mod.FALLBACK_SOURCE).length >= 2))]);
    const after = reportsFor(h.events, mod.FALLBACK_SOURCE);
    trace.push(["after-count", after.length]);
    trace.push(["after-working", /--state working/.test(after[1])]);
    trace.push(["seq-increases", seqOf(after[1]) > seqOf(after[0])]);
    await sleep(80);
    trace.push(["no-recovery", ladder.tier()]);
    ladder.stop();
    ladder.stop();
    trace.push(["broker-released", h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length]);
    trace.push(["fallback-released", h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length]);
    h.setWorking(false);
    await sleep(60);
    trace.push(["poll-cleared", reportsFor(h.events, mod.FALLBACK_SOURCE).length]);
  } finally {
    h.cleanup();
  }
  assert.deepEqual(
    trace,
    SIGNAL3_TRACE,
    "no broker → fallback from t0 (one idle report, agent label, Date.now()-scale seq, broker source silent), a working change adds a second report with a strictly larger seq, nothing recovers, teardown releases BOTH sources once each, and the poll timer is cleared after stop",
  );
});

test("§5.3 broker tier: the fork is the single writer — the ladder sends nothing until a signal", async () => {
  const h = herdrladderHarness();
  try {
    const mod = await import(LADDER_SRC);
    const ladder = mod.startHerdrLadder(h.opts());
    assert.equal(ladder.tier(), "broker");
    h.setWorking(true);
    await sleep(80);
    assert.equal(reportsFor(h.events, mod.FALLBACK_SOURCE).length, 0, "no fallback reports while the broker tier is healthy");
    assert.equal(reportsFor(h.events, mod.BROKER_SOURCE).length, 0);
    assert.equal(h.events.includes("pause"), false, "no tier controls fire while healthy");
    ladder.stop();
    assert.equal(h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length, 1, "teardown releases BOTH sources (§5.5)");
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 1);
  } finally {
    h.cleanup();
  }
});
