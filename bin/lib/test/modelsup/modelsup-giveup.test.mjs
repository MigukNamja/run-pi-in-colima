/**
 * Seam: bin/modelsup.sh (bin/lib/modelsuplib) — bounded restarts. The
 * supervisor tries, gives up loudly, then keeps trying slowly; one notification
 * per give-up, and a recovery notice when the service comes back by itself.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { dispose, fixture, harness, noticesOf, probeStub, read, run, startStub, stateOf } from "./helpers.mjs";

const withFixture = async (fn) => {
  const dir = fixture();
  try {
    return await fn(dir, harness(dir));
  } finally {
    dispose(dir);
  }
};

const deadRun = (h, options = {}) =>
  run({
    ...h.env,
    MODESUP_PROBE_CMD: probeStub(h.work, ["2"]),
    MODESUP_START_CMD: startStub(h.work, "exit 0"),
    MODESUP_MAX_FAILURES: "2",
    MODESUP_RETRY_DELAY_S: "3600",
    ...options,
  });

test("giving up is loud, and the retries after it are slow", async () => {
  await withFixture(async (dir, h) => {
    const r = deadRun(h, { MODESUP_MAX_LOOPS: "2" });
    assert.equal(r.status, 0, r.stderr);
    const state = stateOf(dir);
    assert.equal(state.failures, "2");
    assert.equal(state.gave_up, "1");
    assert.equal(state.cumulative, "2");
    assert.deepEqual(noticesOf(dir), ["gaveup"], "one notice for the give-up, not one per retry");
    assert.ok(read(`${h.work}/delays`).split("\n").includes("3600"), "after giving up the retry is hourly");
  });
});

test("further crashes after the give-up stay quiet", async () => {
  await withFixture(async (dir, h) => {
    assert.equal(deadRun(h, { MODESUP_MAX_LOOPS: "2" }).status, 0);
    assert.deepEqual(noticesOf(dir), ["gaveup"]);
    const again = harness(dir, { clock: 5000 });
    const r = deadRun(again, { MODESUP_MAX_LOOPS: "2" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(noticesOf(dir), ["gaveup"], "the owner is told once, not every hour");
    assert.equal(stateOf(dir).cumulative, "4");
    assert.equal(stateOf(dir).gave_up, "1");
  });
});

test("a service that answers again announces its recovery once", async () => {
  await withFixture(async (dir, h) => {
    assert.equal(deadRun(h, { MODESUP_MAX_LOOPS: "2" }).status, 0);
    assert.equal(stateOf(dir).gave_up, "1");

    const back = harness(dir, { clock: 9000 });
    const r = run({
      ...back.env,
      MODESUP_PROBE_CMD: probeStub(back.work, ["0"]),
      MODESUP_START_CMD: startStub(back.work, "exec sleep 300"),
      MODESUP_MAX_LOOPS: "1",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(noticesOf(dir), ["gaveup", "recovered"]);
    const state = stateOf(dir);
    assert.equal(state.gave_up, "0");
    assert.equal(state.failures, "0");
    assert.equal(state.cumulative, "2", "recovery clears the flags, not the history");
  });
});
