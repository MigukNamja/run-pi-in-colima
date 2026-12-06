/**
 * Seam: bin/modelsup.sh (bin/lib/modelsuplib) — the restart ledger. Counters
 * live in the state file so a supervisor that is itself restarted keeps the
 * crash count, and ten minutes of continuous health clears it without losing
 * the lifetime tally.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { dispose, fixture, harness, probeStub, run, startStub, stateOf } from "./helpers.mjs";

const withFixture = async (fn) => {
  const dir = fixture();
  try {
    return await fn(dir, harness(dir));
  } finally {
    dispose(dir);
  }
};

const alwaysDead = (h) => ({
  MODESUP_PROBE_CMD: probeStub(h.work, ["2"]),
  MODESUP_START_CMD: startStub(h.work, "exit 0"),
  MODESUP_MAX_LOOPS: "1",
});

test("the crash counter survives the supervisor being restarted", async () => {
  await withFixture(async (dir, h) => {
    const env = { ...h.env, ...alwaysDead(h), MODESUP_MAX_FAILURES: "5" };
    assert.equal(run(env).status, 0);
    assert.equal(stateOf(dir).failures, "1");
    assert.equal(stateOf(dir).cumulative, "1");

    const again = harness(dir, { ...h });
    const second = run({ ...again.env, ...alwaysDead(again), MODESUP_MAX_FAILURES: "5" });
    assert.equal(second.status, 0, second.stderr);
    const state = stateOf(dir);
    assert.equal(state.failures, "2", "a fresh supervisor reads the ledger, it does not start at zero");
    assert.equal(state.cumulative, "2");
    assert.equal(state.gave_up, "0");
  });
});

test("ten minutes of continuous health clears the failures but keeps the tally", async () => {
  await withFixture(async (dir, h) => {
    const first = run({ ...h.env, ...alwaysDead(h), MODESUP_MAX_FAILURES: "9", MODESUP_MAX_LOOPS: "1" });
    assert.equal(first.status, 0, first.stderr);
    assert.equal(stateOf(dir).failures, "1");

    const healthy = harness(dir, { clock: 1060, step: 60 });
    const second = run({
      ...healthy.env,
      MODESUP_PROBE_CMD: probeStub(healthy.work, ["2", "0"]),
      MODESUP_START_CMD: startStub(healthy.work, "exit 0"),
      MODESUP_MAX_FAILURES: "9",
      MODESUP_MAX_LOOPS: "14",
      MODESUP_HEALTHY_RESET_S: "600",
    });
    assert.equal(second.status, 0, second.stderr);
    const state = stateOf(dir);
    assert.equal(state.failures, "0", "the crash counter is a decay window, not a life sentence");
    assert.equal(state.cumulative, "1", "the lifetime tally is kept");
    assert.equal(state.gave_up, "0");
  });
});

test("a crash inside the decay window stacks on the previous one", async () => {
  await withFixture(async (dir, h) => {
    const env = { ...h.env, ...alwaysDead(h), MODESUP_MAX_FAILURES: "5" };
    assert.equal(run(env).status, 0);
    const second = run({
      ...h.env,
      ...alwaysDead(h),
      MODESUP_STATE_FILE: `${h.work}/state`,
      MODESUP_LOG: `${h.work}/log`,
      MODESUP_MAX_FAILURES: "5",
    });
    assert.equal(second.status, 0, second.stderr);
    assert.equal(stateOf(dir).failures, "2");
  });
});
