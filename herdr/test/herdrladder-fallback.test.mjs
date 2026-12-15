import { test } from "node:test";
import assert from "node:assert/strict";
import { LADDER_SRC, sleep, waitFor, herdrladderHarness, reportsFor, seqOf } from "./herdrladder-fixture.mjs";

test("§5.1/§5.3 fallback tier: change-driven reports only — idle/working vocabulary, never metadata, per-source seq stream", async () => {
  const h = herdrladderHarness();
  try {
    const mod = await import(LADDER_SRC);
    const ladder = mod.startHerdrLadder(h.opts());
    ladder.engageFallback();
    h.setWorking(true);
    assert.ok(await waitFor(() => reportsFor(h.events, mod.FALLBACK_SOURCE).length >= 2), "the engage's first report plus the change-driven one");
    h.setWorking(true);
    await sleep(50);
    let reports = reportsFor(h.events, mod.FALLBACK_SOURCE);
    assert.equal(reports.length, 2, "the engage's first report + one change-driven report; no duplicates while unchanged");
    assert.match(reports[1], /--state working/);
    h.setWorking(false);
    assert.ok(await waitFor(() => reportsFor(h.events, mod.FALLBACK_SOURCE).length >= 3), "the change back to idle produces the third report");
    reports = reportsFor(h.events, mod.FALLBACK_SOURCE);
    assert.equal(reports.length, 3);
    assert.match(reports[2], /--state idle/);
    for (const r of reports) {
      assert.match(r, /--state (idle|working) --seq/, "the fallback's state vocabulary is idle/working only (never blocked — it cannot know)");
      assert.ok(!r.includes("resume"), "the fallback never carries resume metadata (§5.1)");
      assert.ok(!r.includes("session"), "the fallback never carries session metadata (§5.1)");
    }
    const seqs = reports.map(seqOf);
    for (let i = 1; i < seqs.length; i++) assert.ok(seqs[i] > seqs[i - 1], "fallback seqs strictly increase (GT rule 3)");
    ladder.stop();
  } finally {
    h.cleanup();
  }
});

test("construction validates its required inputs", async () => {
  const h = herdrladderHarness();
  try {
    const mod = await import(LADDER_SRC);
    assert.throws(() => mod.startHerdrLadder(h.opts({ paneId: "" })), /paneId, run and working are required/);
    assert.throws(() => mod.startHerdrLadder(h.opts({ run: undefined })), /paneId, run and working are required/);
    assert.throws(() => mod.startHerdrLadder(h.opts({ working: undefined })), /paneId, run and working are required/);
  } finally {
    h.cleanup();
  }
});
