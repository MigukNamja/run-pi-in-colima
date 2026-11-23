/**
 * Seam: the repair budget belongs to a strand (#990) — a landing or a park ends the strand and zeroes the budget, so a night's
 * earlier repairs never starve the next strand; every park counts toward the consecutive-park breaker.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { progressReset } from "../../src/afkoutcome.mjs";
import { MAX_CONSECUTIVE_PARKS, repairSessionsLeft } from "../../src/afkparked.mjs";
import { SETTLED, parkedContinue } from "../../src/afkparkflow.mjs";

test("#990 a landing returns the whole repair budget to the next strand", () => {
  const state = { repairSessions: 2, repairFailures: 1, consecutiveParks: 2 };
  assert.equal(repairSessionsLeft(state.repairSessions), false);
  progressReset(state);
  assert.equal(repairSessionsLeft(state.repairSessions), true);
  assert.equal(state.repairFailures, 0);
  assert.equal(state.consecutiveParks, 0);
});

test("#990 a park zeroes the repair budget too", () => {
  const state = { repairSessions: 2, repairFailures: 2 };
  Object.assign(state, SETTLED);
  assert.equal(repairSessionsLeft(state.repairSessions), true);
  assert.equal(state.repairFailures, 0);
});

test("#990 the third consecutive park stops the night, the first two continue", () => {
  const written = [];
  const turn = { errOut: { write: (s) => written.push(s) }, night: { parkedTonight: [] } };
  const state = { consecutiveParks: 0 };
  const summary = { skipped: 0 };
  const results = [701, 702, 703].map((ticket) => {
    return parkedContinue({ turn, state, summary, rec: { ticket } });
  });
  assert.deepEqual(results.map((r) => r.next), ["continue", "continue", "stop"]);
  assert.equal(results[2].exitCode, 1);
  assert.equal(MAX_CONSECUTIVE_PARKS, 3);
  assert.equal(summary.skipped, 3);
  assert.match(results[2].stopReason, /3 strands in a row were parked/);
});
