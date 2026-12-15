import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LADDER_SRC, sleep, waitFor, herdrladderHarness, isRelease, reportsFor, seqOf } from "./herdrladder-fixture.mjs";
const LIVE_MODULE = resolve(import.meta.dirname, "..", "..", ".sandcastle", "herdr", "herdr-ladder.mjs");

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
  try {
    const mod = await import(LADDER_SRC);
    const ladder = mod.startHerdrLadder(h.opts({ broker: undefined }));
    assert.equal(ladder.tier(), "fallback");
    const reports = reportsFor(h.events, mod.FALLBACK_SOURCE);
    assert.equal(reports.length, 1, "exactly one forced first report at t0");
    assert.match(reports[0], /--state idle/, "t0 report is idle (no live session yet)");
    assert.match(reports[0], /--agent pi/, "the shared agent label rides every report");
    assert.ok(seqOf(reports[0]) > 1e12, "the fallback seq rides the Date.now() scale (GT rule 3)");
    assert.equal(reportsFor(h.events, mod.BROKER_SOURCE).length, 0, "the broker source is never written by the fallback");
    h.setWorking(true);
    assert.ok(await waitFor(() => reportsFor(h.events, mod.FALLBACK_SOURCE).length >= 2), "the working change produces the second fallback report");
    const after = reportsFor(h.events, mod.FALLBACK_SOURCE);
    assert.equal(after.length, 2);
    assert.match(after[1], /--state working/);
    assert.ok(seqOf(after[1]) > seqOf(after[0]), "fallback seqs strictly increase (GT rule 3)");
    await sleep(80);
    assert.equal(ladder.tier(), "fallback", "signal 3 has nothing to recover into (no channel env baked)");
    ladder.stop();
    ladder.stop();
    assert.equal(h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length, 1, "teardown releases the broker source too (§5.5: BOTH sources)");
    assert.equal(h.events.filter((e) => isRelease(e, mod.FALLBACK_SOURCE)).length, 1);
    h.setWorking(false);
    await sleep(60);
    assert.equal(reportsFor(h.events, mod.FALLBACK_SOURCE).length, 2, "no reports after stop — the poll timer is cleared");
  } finally {
    h.cleanup();
  }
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
