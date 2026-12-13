/**
 * Seam: the AFK queue record's shape (#1409) — one owner declares every field, and the two operations a mirror used to restate are asked of that owner.
 * What follows is decisions on the record, not accidents: which fields survive a park, that a park reset holds nothing shared between parks, which the early-absorb snapshot carries, and which default a missing refusal kind names.
 * A field added to `loopState()` breaks the first test until the author records which side of the park it belongs on.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { loopState, settled, counters } from "../../src/afkq/afkq-summary.mjs";
import { settleEarlyAbsorb } from "../../src/afkq/afkq-earlyabsorb.mjs";

const SURVIVES_A_PARK = [
  "startedAt",
  "banners",
  "tried",
  "landed",
  "runLanded",
  "staged",
  "stagedReliance",
  "reportedSkips",
  "tickets",
  "earlyAbsorbUsed",
  "probeRepairUsed",
  "boundaryVia",
  "consecutiveParks",
  "startupStop",
  "envStreak",
  "lastWatchdog",
];

const CARRIED_BY_A_SNAPSHOT = ["consecutiveFailures", "consecutiveRefusals", "repairFailures", "refusalStopReason", "retryAttempts", "pendingAbsorb"];

const sorted = (xs) => [...xs].sort();

const sink = () => {
  const lines = [];
  return { text: "", write: lines.push.bind(lines), lines };
};

test("the owner declares all 31 fields, and a park resets exactly the 15 it names", () => {
  const fields = Object.keys(loopState(Date.now()));
  assert.equal(fields.length, 31, `loopState declares ${fields.length} fields — record which side of a park the new one belongs on`);
  const reset = Object.keys(settled());
  assert.deepEqual(sorted(reset.filter((k) => !fields.includes(k))), [], "the park reset names a field loopState no longer declares");
  assert.deepEqual(sorted(fields.filter((k) => !reset.includes(k))), sorted(SURVIVES_A_PARK), "the fields a park leaves alone changed — decide, then record it here");
});

test("a park re-arms the exit-landing absorb but not the early absorb — the recorded decision", () => {
  const reset = Object.keys(settled());
  assert.ok(reset.includes("absorbUsed"), "absorbUsed is re-armed by a park");
  assert.ok(!reset.includes("earlyAbsorbUsed"), "earlyAbsorbUsed survives a park, so the exit landing owns a second attempt");
});

test("every field a park resets holds a primitive, so one reset object can serve every park", () => {
  const shared = Object.entries(settled()).filter(([, v]) => v !== null && typeof v !== "number" && typeof v !== "string" && typeof v !== "boolean");
  assert.deepEqual(shared, [], `a park reset holding a reference would be shared by every park: ${shared.map(([k]) => k).join(", ")}`);
});

test("the early-absorb snapshot reads the six fields the owner names, from the record", () => {
  const state = loopState(Date.now());
  const snapshotted = Object.keys(counters(state));
  assert.deepEqual(sorted(snapshotted), sorted(CARRIED_BY_A_SNAPSHOT));
  assert.deepEqual(sorted(snapshotted.filter((k) => !Object.keys(state).includes(k))), [], "the snapshot names a field loopState no longer declares");
  state.consecutiveRefusals = 2;
  state.refusalStopReason = "stop here";
  assert.deepEqual(counters(state), { consecutiveFailures: 0, consecutiveRefusals: 2, repairFailures: 0, refusalStopReason: "stop here", retryAttempts: 0, pendingAbsorb: false });
});

test("a missing refusal kind reads the one default every reader uses", () => {
  const state = loopState(Date.now());
  const errOut = sink();
  const outcome = settleEarlyAbsorb({ outcome: { next: "stop" }, snapshot: { failed: 0, root: null, stagingTip: null, fields: counters(state) }, state, summary: { failed: 0 }, errOut });
  assert.equal(outcome.next, "continue");
  assert.match(errOut.lines.join(""), /\(unknown\)/);
});
