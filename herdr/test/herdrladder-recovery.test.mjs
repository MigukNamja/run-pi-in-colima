import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { LADDER_SRC, sleep, waitFor, herdrladderHarness, isRelease, probeTarget } from "./herdrladder-fixture.mjs";

test("§5.3 recovery gate: without a passing herdr.sock probe the ladder never recovers (even listener-up + marker not dead)", async () => {
  const h = herdrladderHarness();
  try {
    const mod = await import(LADDER_SRC);
    const ladder = mod.startHerdrLadder(h.opts({ stabilizeMs: 30 }));
    ladder.engageFallback();
    await sleep(200);
    assert.equal(ladder.tier(), "fallback", "the probe fails (no socket path) → no recovery, ever");
    assert.ok(!h.events.includes("resume"), "the broker must never resume while unhealthy");
    ladder.stop();
  } finally {
    h.cleanup();
  }
});

test("§5.3/§5.4 recovery: rebind while down, then healthy + marker ok + stabilization → release(fallback) BEFORE resume", async () => {
  const h = herdrladderHarness();
  const probe = await probeTarget(h.dir);
  try {
    const mod = await import(LADDER_SRC);
    h.setListening(false);
    const ladder = mod.startHerdrLadder(h.opts({ socketPath: probe.path, stabilizeMs: 60 }));
    writeFileSync(h.markerPath, "dead 1700000000000\n");
    assert.ok(await waitFor(() => h.events.includes("rebind")), "the fresh dead marker engages the fallback and the ladder rebinds while down (§5.4)");
    assert.equal(ladder.tier(), "fallback");
    writeFileSync(h.markerPath, "ok 1700000000001\n");
    assert.ok(await waitFor(() => ladder.tier() === "broker"), "recovery after the stabilization window");
    const resumeIdx = h.events.indexOf("resume");
    const relIdx = h.events.findIndex((e) => isRelease(e, mod.FALLBACK_SOURCE));
    assert.ok(relIdx >= 0, "the fallback source is released on recovery");
    assert.ok(resumeIdx > relIdx, "the fallback release must precede broker.resume() (§5.3: outgoing tier stops first)");
    assert.ok(
      h.events.some((e) => e.includes("TIER CHANGE fallback->broker")),
      "the recovery transition is audit-logged too (spec §7, #68)",
    );
    ladder.stop();
  } finally {
    probe.server.close();
    h.cleanup();
  }
});

test("§5.3 stabilization window: health must hold continuously — a reset restarts the window", async () => {
  const h = herdrladderHarness();
  try {
    const mod = await import(LADDER_SRC);
    const probe = await probeTarget(h.dir, "probe-a.sock");
    const ladder = mod.startHerdrLadder(h.opts({ socketPath: probe.path, stabilizeMs: 120 }));
    ladder.engageFallback();
    await sleep(90);
    assert.equal(ladder.tier(), "fallback");
    await new Promise((res) => probe.server.close(res));
    await sleep(60);
    assert.equal(ladder.tier(), "fallback", "health dropped before the window elapsed → no recovery");
    assert.ok(h.events.some((e) => e.startsWith("log recovery candidacy reset")), "the reset is logged");
    const probe2 = await probeTarget(h.dir, "probe-a.sock");
    assert.ok(await waitFor(() => ladder.tier() === "broker", { timeoutMs: 1000 }), "recovery only after the full window following the reset");
    ladder.stop();
    probe2.server.close();
  } finally {
    h.cleanup();
  }
});
