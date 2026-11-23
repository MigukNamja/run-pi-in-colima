import { test } from "node:test";
import assert from "node:assert/strict";
import { probeRepairable } from "../../src/afkq/afkq-declaredred.mjs";
import { buildProbeRedRepairPrompt, imageGapSteps, probeRedEvidence } from "../../src/afkq/afkq-probered-evidence.mjs";
import { mergeBlockedLabel } from "../../src/afksync.mjs";
import { parkable } from "../../src/afkparked.mjs";
import { hostEnvironmentalRefusal } from "../../src/afkparkflow.mjs";

const imageGap = {
  verdict: "red",
  failing: [{ step: "shellcheck", outcome: "capability", install: "apt-get install shellcheck" }],
  differential: [{ step: "shellcheck", host: "pass", container: "capability", bucket: "container-only" }],
};
const hostAndImageGap = {
  verdict: "red",
  failing: [{ step: "shellcheck", outcome: "capability", install: "apt-get install shellcheck" }],
  differential: [{ step: "shellcheck", host: "capability", container: "capability", bucket: "both" }],
};
const fresh = {};

test("#869 an image-side capability red is repairable only with the lock off; a host-side one never is", () => {
  assert.equal(probeRepairable({ record: imageGap }, fresh, false), true);
  assert.equal(probeRepairable({ record: imageGap }, fresh, true), false);
  assert.equal(probeRepairable({ record: imageGap }, fresh), false);
  assert.equal(probeRepairable({ record: hostAndImageGap }, fresh, false), false);
  assert.equal(probeRepairable({ record: imageGap }, { probeRepairUsed: true }, false), false);
});

test("#869 a failing step stays repairable under either lock, as today", () => {
  const record = { verdict: "red", failing: [{ step: "unit", outcome: "fail" }], differential: [] };
  assert.equal(probeRepairable({ record }, fresh, true), true);
  assert.equal(probeRepairable({ record }, fresh, false), true);
});

test("#869 the image gap reaches the evidence and the repair prompt only with the lock off", () => {
  assert.equal(imageGapSteps(hostAndImageGap).length, 0);
  const lockOn = probeRedEvidence("/nonexistent", imageGap, true);
  assert.ok(lockOn.some((l) => l.includes("filtered out as capability")));
  const off = probeRedEvidence("/nonexistent", imageGap, false);
  assert.ok(off.some((l) => l.startsWith("- image gap:") && l.includes("apt-get install shellcheck")));
  assert.match(buildProbeRedRepairPrompt({ issueNumber: 7, evidence: off, humanOnly: false }), /edit to the image definition/);
  assert.doesNotMatch(buildProbeRedRepairPrompt({ issueNumber: 7, evidence: off, humanOnly: true }), /edit to the image definition/);
  assert.doesNotMatch(buildProbeRedRepairPrompt({ issueNumber: 7, evidence: lockOn, humanOnly: false }), /edit to the image definition/);
});

test("#869 the boundary's capability refusals stay host-side: ready-for-human, never parked-as-agent-work, flag-independent", () => {
  assert.equal(mergeBlockedLabel("capability"), "ready-for-human");
  assert.equal(hostEnvironmentalRefusal("capability", "no tool: shellcheck"), true);
  assert.equal(parkable({ verdict: "own", kind: "capability" }), true);
  assert.equal(parkable({ verdict: "inherited", kind: "capability" }), false);
});
