import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { LADDER_SRC, sleep, waitFor, herdrladderHarness, isReport, isRelease } from "./herdrladder-fixture.mjs";

test("§5.2/§5.3 signal 1: upstream failure engages with quiescent ordering — pause → release(broker) → first fallback report; re-firing is a no-op", async () => {
  const h = herdrladderHarness();
  try {
    const mod = await import(LADDER_SRC);
    const ladder = mod.startHerdrLadder(h.opts());
    h.setWorking(true);
    ladder.engageFallback();
    assert.equal(ladder.tier(), "fallback");
    const pauseIdx = h.events.indexOf("pause");
    const relIdx = h.events.findIndex((e) => isRelease(e, mod.BROKER_SOURCE));
    const repIdx = h.events.findIndex((e) => isReport(e, mod.FALLBACK_SOURCE));
    assert.ok(pauseIdx >= 0, "the broker writer must be quiesced (pause)");
    assert.ok(relIdx > pauseIdx, "the outgoing tier is released AFTER the pause (quiesce including release, §5.2)");
    assert.ok(repIdx > relIdx, "the incoming tier's first report comes only after the outgoing tier fully stopped (§5.3)");
    assert.match(h.events[repIdx], /--state working/);
    assert.ok(
      h.events.some((e) => e.startsWith("log TIER CHANGE broker->fallback (signal: upstream-failure)")),
      "every tier transition is audit-logged with its triggering signal (spec §7, #68)",
    );
    assert.ok(!h.events.includes("resume"), "no resume on engage");
    const snapshot = h.events.length;
    ladder.engageFallback();
    assert.equal(h.events.length, snapshot, "engage is a one-way door — re-firing must be a no-op");
    assert.equal(h.events.filter((e) => isRelease(e, mod.BROKER_SOURCE)).length, 1, "the engage release is the only broker-source release");
    ladder.stop();
  } finally {
    h.cleanup();
  }
});

test("§5.2 signal 2: a FRESH dead marker engages; the construction-time snapshot never does; a fresh ok clears the flag", async () => {
  const mod = await import(LADDER_SRC);
  const h1 = herdrladderHarness();
  try {
    const ladder1 = mod.startHerdrLadder(h1.opts());
    writeFileSync(h1.markerPath, "dead 1700000000000\n");
    assert.ok(await waitFor(() => ladder1.tier() === "fallback"), "a fresh dead write (bytes changed this run) must engage signal 2");
    ladder1.stop();
  } finally {
    h1.cleanup();
  }

  const h2 = herdrladderHarness({ marker: "dead 1700000000000\n" });
  try {
    const ladder2 = mod.startHerdrLadder(h2.opts());
    await sleep(80);
    assert.equal(ladder2.tier(), "broker", "the marker persists across runs — its construction-time content is a snapshot, not a signal");
    writeFileSync(h2.markerPath, "ok 1700000000001\n");
    await sleep(80);
    assert.equal(ladder2.tier(), "broker", "a fresh ok write clears the dead flag without engaging");
    writeFileSync(h2.markerPath, "dead 1700000000002\n");
    assert.ok(await waitFor(() => ladder2.tier() === "fallback"), "a fresh dead write after the ok engages");
    ladder2.stop();
  } finally {
    h2.cleanup();
  }
});
