import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeBlockedFailures, mergeBlockedRefs, mergeBlockedTips, mergeBlockedBody } from "../src/afkbugbody.mjs";
import { rejectionSignature } from "../src/afkblame.mjs";
import { networkSignatureOf, staleMarkerLines } from "../src/afkdeepgate.mjs";
import { noProgressStop, progressReset, workReachedBoundary } from "../src/afkoutcome.mjs";

const TIP = "a".repeat(40);

test("mergeBlockedTips answers the 40-character tips a bug body records, and none for a body that carries no marker", () => {
  const body = `<!-- afk:merge-blocked tip=${TIP} -->\n<!-- afk:merge-blocked tip=${"b".repeat(40)} -->`;
  assert.deepEqual(mergeBlockedTips(body), [TIP, "b".repeat(40)]);
  assert.deepEqual(mergeBlockedTips("nothing recorded here"), []);
  assert.deepEqual(mergeBlockedTips(null), []);
});

test("mergeBlockedTips reads the marker out of a body the merge-blocked bug itself wrote", () => {
  const body = mergeBlockedBody({ tip: TIP, count: 2, kind: "shape", refs: [7], detail: "x", rejected: null, repairFailures: 0 });
  assert.deepEqual(mergeBlockedTips(body), [TIP]);
});

test("mergeBlockedRefs collects the ticket numbers the refs line carries, deduped", () => {
  assert.deepEqual(mergeBlockedRefs("refs: #7, #8\nrefs: #7, #9"), [7, 8, 9]);
  assert.deepEqual(mergeBlockedRefs("no refs line"), []);
});

test("mergeBlockedFailures answers the last count the body recorded, and zero for a body with none", () => {
  assert.equal(mergeBlockedFailures("repair attempts failed: 1\nrepair attempts failed: 3"), 3);
  assert.equal(mergeBlockedFailures("repair attempts failed: 0"), 0);
  assert.equal(mergeBlockedFailures(""), 0);
});

test("rejectionSignature folds a rejection's first line to a ticket-independent signature", () => {
  assert.equal(rejectionSignature("gate failed for #661 on line 12\nsecond line"), "gate failed for N on line N");
  assert.equal(rejectionSignature(null), "");
});

test("rejectionSignature stays inside the 200 characters the environment streak matches on", () => {
  const signature = rejectionSignature("x".repeat(500));
  assert.equal(signature.length, 200);
  assert.equal(signature, "x".repeat(200));
});

test("rejectionSignature refuses a detail that is not text rather than signing every failure alike", () => {
  assert.throws(() => rejectionSignature(42), /rejectionSignature signs the rejection from/);
});

test("networkSignatureOf names the transient signature a failure carries, and nothing for a docker refusal", () => {
  assert.equal(networkSignatureOf("boom: Read timed out after 30s"), "Read timed out");
  assert.equal(networkSignatureOf("docker unavailable (CLI or daemon)"), null);
  assert.equal(networkSignatureOf("the suite went red"), null);
});

test("staleMarkerLines prints the ignored marker's own recorded tickets and time", () => {
  const lines = staleMarkerLines({ landed: 4, requiredAt: "2026-01-01T00:00:00Z" });
  assert.match(lines, /ignores a stale deepRequired marker/);
  assert.ok(lines.includes("4") && lines.includes("2026-01-01T00:00:00Z"));
  assert.match(staleMarkerLines({}), /\? tickets at \?\./);
});

test("workReachedBoundary counts a landed boundary and never a refusal", () => {
  assert.equal(workReachedBoundary({ outcome: "synced" }), true);
  assert.equal(workReachedBoundary({ outcome: "conflict" }), true);
  assert.equal(workReachedBoundary({ outcome: "refused" }), false);
  assert.equal(workReachedBoundary({ outcome: "nothing-to-sync" }), false);
});

test("noProgressStop stops the night carrying the reason that made no progress", () => {
  const stop = noProgressStop({}, "the boundary cannot land the work");
  assert.equal(stop.next, "stop");
  assert.equal(stop.exitCode, 1);
  assert.match(stop.stopReason, /3 sessions in a row made no progress — the boundary cannot land the work/);
});

test("progressReset clears every counter and record the next session's stop decision reads", () => {
  const state = { strand: { tip: TIP }, repairSessions: 2, repairFailures: 1, consecutiveParks: 3, consecutiveFailures: 2, consecutiveRefusals: 1, refusalStopReason: "old", retryAction: {}, retryAttempts: 4, lastRejection: {}, envStreak: {}, lastWatchdog: {} };
  progressReset(state);
  assert.deepEqual(state, { strand: null, repairSessions: 0, repairFailures: 0, consecutiveParks: 0, consecutiveFailures: 0, consecutiveRefusals: 0, refusalStopReason: null, retryAction: null, retryAttempts: 0, lastRejection: null, envStreak: null, lastWatchdog: null });
});
