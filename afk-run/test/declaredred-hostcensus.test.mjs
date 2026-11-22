import assert from "node:assert/strict";
import { test } from "node:test";
import { declaredRedBaseline } from "../src/afkq/afkq-declaredred.mjs";

test("the declared baseline carries the host census so the container check can honour waivers", () => {
  const hostCensus = { runpath: { outcome: "pass" } };
  const b = declaredRedBaseline("/nonexistent", { sha: "a", verdict: "red", failing: [], hostCensus });
  assert.deepEqual(b.hostCensus, hostCensus);
  assert.deepEqual(declaredRedBaseline("/nonexistent", { sha: "a", failing: [] }).hostCensus, {});
});
