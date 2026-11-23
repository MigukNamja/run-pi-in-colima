import test from "node:test";
import assert from "node:assert/strict";
import { parseBaselineOutput } from "../../src/afkqueue.mjs";

test("per-step took lines land in stepSecs and leave the census alone", () => {
  const out = "\n== deps\n   PASS deps\n   took deps 3s\n\n== suite\n   PASS suite\n   took suite 240s\n";
  const parsed = parseBaselineOutput(out);
  assert.deepEqual(parsed.stepSecs, { deps: 3, suite: 240 });
  assert.equal(parsed.census.suite.outcome, "pass");
});

test("output without took lines yields an empty stepSecs", () => {
  assert.deepEqual(parseBaselineOutput("== deps\n   PASS deps\n").stepSecs, {});
});
