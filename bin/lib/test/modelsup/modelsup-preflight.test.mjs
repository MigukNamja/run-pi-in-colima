/**
 * Seam: bin/modelsup.sh (bin/lib/modelsuplib) — the three preflight states.
 * A hand-run instance is adopted and never killed, a port held by another
 * process is a conflict that consumes no retries, and a free port spawns.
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

test("a healthy service is adopted: monitor only, the start command never runs", async () => {
  await withFixture(async (dir, h) => {
    const env = { ...h.env, MODESUP_PROBE_CMD: probeStub(h.work, ["0", "0", "0"]), MODESUP_START_CMD: startStub(h.work, "sleep 300"), MODESUP_MAX_LOOPS: "3" };
    const r = run(env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(`${h.work}/started`), "", "an adopted service must never be spawned");
    const state = stateOf(dir);
    assert.equal(state.cumulative, "0");
    assert.equal(state.failures, "0");
    assert.ok(Number(state.healthy_since) > 0, "the adopted instance is healthy from the first probe");
  });
});

test("an occupied-but-unhealthy port is a conflict: it notifies once and counts no crash", async () => {
  await withFixture(async (dir, h) => {
    const env = { ...h.env, MODESUP_PROBE_CMD: probeStub(h.work, ["3", "3", "3"]), MODESUP_START_CMD: startStub(h.work, "sleep 300"), MODESUP_MAX_LOOPS: "3" };
    const r = run(env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(`${h.work}/started`), "", "a port conflict must not spawn over the other process");
    assert.deepEqual(noticesOf(dir), ["portconflict"], "the conflict notifies exactly once, not per retry");
    const state = stateOf(dir);
    assert.equal(state.failures, "0", "a conflict is never a crash");
    assert.equal(state.cumulative, "0");
    assert.equal(state.gave_up, "0");
  });
});

test("a free port spawns, and the start delay staggers the spawn", async () => {
  await withFixture(async (dir, h) => {
    const env = {
      ...h.env,
      MODESUP_PROBE_CMD: probeStub(h.work, ["2", "0", "0"]),
      MODESUP_START_CMD: startStub(h.work, "exec sleep 300"),
      MODESUP_START_DELAY_S: "30",
      MODESUP_MAX_LOOPS: "2",
    };
    const r = run(env);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(read(`${h.work}/started`).startsWith("start "), "a free port spawns the server");
    assert.equal(stateOf(dir).cumulative, "0", "a server that comes up healthy inside the grace is not a crash");
  });
});

test("an answering-but-not-ready server is recorded degraded and never killed", async () => {
  await withFixture(async (dir, h) => {
    const env = {
      ...h.env,
      MODESUP_PROBE_CMD: probeStub(h.work, ["2", "1"]),
      MODESUP_START_CMD: startStub(h.work, "trap '' TERM; sleep 5"),
      MODESUP_MAX_LOOPS: "2",
    };
    const r = run(env);
    assert.equal(r.status, 0, r.stderr);
    const state = stateOf(dir);
    assert.ok(Number(state.degraded) > 0, "not-ready is recorded as a degraded state");
    assert.equal(state.failures, "0", "not-ready is never a crash, so it never restarts a 35B model");
    assert.equal(state.cumulative, "0");
    assert.deepEqual(noticesOf(dir), [], "not-ready alone is not a notice");
  });
});

test("a missing probe command refuses by name instead of guessing an endpoint", async () => {
  await withFixture(async (dir, h) => {
    const env = { ...h.env, MODESUP_PROBE_CMD: "" };
    const r = run(env);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /MODESUP_PROBE_CMD is required/);
  });
});
