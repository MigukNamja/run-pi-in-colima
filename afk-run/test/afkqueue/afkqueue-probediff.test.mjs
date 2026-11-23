/**
 * the probe's verdict plumbing: the four differential buckets, waiver consumption by step, and the default gate's executor form under AFK_PROBE_TIMEOUT_SECS
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  defaultProbeGate, probeDifferential, probeVerdict,
} from "./afkqueue-helpers.mjs";

const hostCensus = {
  deps: { outcome: "pass", install: null },
  comments: { outcome: "fail", install: null },
  secrets: { outcome: "pass", install: null },
  workflows: { outcome: "pass", install: null },
};
const containerCensus = {
  deps: { outcome: "pass", install: null },
  comments: { outcome: "pass", install: null },
  secrets: { outcome: "fail", install: null },
  suite: { outcome: "fail", install: null },
};
const allPass = {
  deps: { outcome: "pass", install: null },
  comments: { outcome: "pass", install: null },
  secrets: { outcome: "pass", install: null },
  suite: { outcome: "pass", install: null },
};
const capabilityCensus = {
  deps: { outcome: "pass", install: null },
  comments: { outcome: "pass", install: null },
  secrets: { outcome: "capability", install: "install gitleaks: brew install gitleaks" },
  suite: { outcome: "pass", install: null },
};

test("#602 the differential classifies the four buckets, and the probe verdict consumes waivers by step", () => {
  const diff = probeDifferential(hostCensus, containerCensus);
  assert.deepEqual(
    diff.map((d) => `${d.step}:${d.bucket}`),
    ["comments:host-only", "deps:pass-both", "secrets:container-only", "suite:container-only", "workflows:pass-both"],
    "only-container / only-host / both / passing-both are the four readings; a step neither census covers reads not-run on both sides and passes the differential",
  );

  const green = probeVerdict({ classification: { verdict: "green", kind: null, parsed: { census: allPass } }, waivers: [] });
  assert.equal(green.verdict, "green", "a green classification over an all-pass census stays green");

  const strictRed = probeVerdict({ classification: { verdict: "green", kind: null, parsed: { census: containerCensus } }, waivers: [] });
  assert.equal(strictRed.verdict, "red", "a status-0 classification whose census still records failures is red — the probe's floor is the census, not the exit code");

  const waived = probeVerdict({
    classification: { verdict: "red-capability", kind: "capability", step: "secrets", parsed: { census: capabilityCensus } },
    waivers: [{ index: 0, step: "secrets", reason: "r", ticket: 5, expiry: "2099-01-01" }],
  });
  assert.equal(waived.verdict, "green-modulo-waivers", "a waivered capability failure is excused");
  assert.deepEqual(waived.consumed.map((w) => w.step), ["secrets"]);

  const partiallyWaived = probeVerdict({
    classification: { verdict: "red-suite", kind: "suite", parsed: { census: containerCensus } },
    waivers: [{ index: 0, step: "suite", reason: "r", ticket: 5, expiry: "2099-01-01" }],
  });
  assert.equal(partiallyWaived.verdict, "red", "one unwaivered failure is red even with another step waived");
  assert.deepEqual(partiallyWaived.unwaivered.map((f) => f.step), ["secrets"]);
  assert.deepEqual(partiallyWaived.consumed.map((w) => w.step), ["suite"]);

  const unknown = probeVerdict({ classification: { verdict: "unknown", kind: "unknown", note: "killed at the bound", parsed: { census: {} } }, waivers: [] });
  assert.equal(unknown.verdict, "unknown");

  const blank = probeVerdict({ classification: { verdict: "green", kind: null, parsed: { census: {} } }, waivers: [] });
  assert.equal(blank.verdict, "green", "a status-0 run whose census is empty is the caller's classify step's problem, not the verdict's");
});

test("#602 the default probe gate is the whole-tree gate's executor form bounded by AFK_PROBE_TIMEOUT_SECS", () => {
  const gate = defaultProbeGate({});
  assert.deepEqual(gate.argv, ["npm", "run", "verify", "--", "--all", "--strict"]);
  assert.equal(gate.timeoutSecs, 1800, "the container run is bounded slower than the host's 600s default");
  const tuned = defaultProbeGate({ AFK_PROBE_TIMEOUT_SECS: "2400" });
  assert.equal(tuned.timeoutSecs, 2400);
  const bad = defaultProbeGate({ AFK_PROBE_TIMEOUT_SECS: "gibberish" });
  assert.equal(bad.timeoutSecs, 1800, "an unparsable bound falls back");
});
