/**
 * #989: noProgressStop, refusalStop and the non-ff absorb path of applySyncOutcome — the state each leaves and the stop reason
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applySyncOutcome, MAX_CONSECUTIVE_FAILURES, noProgressStop, refusalStop } from "../src/afkoutcome.mjs";

const freshState = (over = {}) => ({ repairFailures: 0, repairSessions: 0, carriedFailures: 0, consecutiveFailures: 0, consecutiveRefusals: 0, retryAttempts: 0, pendingAbsorb: false, strand: null, ...over });

async function apply(sync, mode, state) {
  const lines = [];
  const summary = { failed: 0, landed: 0, skipped: 0, absorbed: 0 };
  const turn = { errOut: { write: (l) => lines.push(l) }, ghFn: null, root: "/nonexistent", night: { parkedTonight: [] } };
  const next = await applySyncOutcome({ sync, mode, state, summary, errOut: turn.errOut, turn });
  return { next, summary, text: lines.join("") };
}

test("noProgressStop names the failure count and the cause and exits 1", () => {
  assert.deepEqual(noProgressStop(freshState(), "the boundary cannot land the work"), {
    next: "stop",
    stopReason: `${MAX_CONSECUTIVE_FAILURES} sessions in a row made no progress — the boundary cannot land the work`,
    exitCode: 1,
  });
});

test("refusalStop stops on the refusal reason after three refusals, on no-progress after three failures, else continues", () => {
  const refused = refusalStop(freshState({ consecutiveRefusals: 3, refusalStopReason: "why" }));
  assert.deepEqual(refused, { next: "stop", stopReason: "why", exitCode: 1 });
  const failed = refusalStop(freshState({ consecutiveFailures: 3 }));
  assert.equal(failed.next, "stop");
  assert.match(failed.stopReason, /3 sessions in a row made no progress — the boundary cannot land the work/);
  assert.equal(refusalStop(freshState({ consecutiveFailures: 2, consecutiveRefusals: 2 })), null);
});

test("a first non-ff refusal queues an absorb session instead of failing", async () => {
  const state = freshState();
  const r = await apply({ outcome: "refused", kind: "non-ff" }, "ticket", state);
  assert.deepEqual(r.next, { next: "continue" });
  assert.equal(state.pendingAbsorb, true);
  assert.equal(state.repairFailures, 0);
  assert.equal(r.summary.failed, 0);
  assert.match(r.text, /the next session absorbs main into afk\/staging/);
});

test("a non-ff refusal in repair mode also spends a repair failure", async () => {
  const state = freshState();
  await apply({ outcome: "refused", kind: "non-ff" }, "repair", state);
  assert.equal(state.pendingAbsorb, true);
  assert.equal(state.repairFailures, 1);
});

test("a non-ff refusal after the absorb was queued counts as a failed session and clears it", async () => {
  const state = freshState({ pendingAbsorb: true, retryAttempts: 2 });
  const r = await apply({ outcome: "refused", kind: "non-ff" }, "ticket", state);
  assert.deepEqual(r.next, { next: "continue" });
  assert.equal(state.pendingAbsorb, false);
  assert.equal(state.consecutiveFailures, 1);
  assert.equal(state.consecutiveRefusals, 1);
  assert.equal(state.retryAttempts, 0);
  assert.equal(r.summary.failed, 1);
  assert.match(state.refusalStopReason, /sync refused \(non-ff\)/);
});

test("a non-ff refusal inside an absorb session fails at once and stops on the third", async () => {
  const state = freshState({ consecutiveFailures: 2, consecutiveRefusals: 2 });
  const r = await apply({ outcome: "refused", kind: "non-ff" }, "absorb", state);
  assert.equal(r.next.next, "stop");
  assert.equal(r.next.exitCode, 1);
  assert.match(r.next.stopReason, /sync refused \(non-ff\)/);
  assert.equal(state.consecutiveRefusals, 3);
  assert.equal(state.repairFailures, 1);
});

test("three failures without three refusals stop with the no-progress reason", async () => {
  const state = freshState({ consecutiveFailures: 2, consecutiveRefusals: 0, pendingAbsorb: true });
  const r = await apply({ outcome: "refused", kind: "non-ff" }, "ticket", state);
  assert.match(r.next.stopReason, /^3 sessions in a row made no progress/);
});
