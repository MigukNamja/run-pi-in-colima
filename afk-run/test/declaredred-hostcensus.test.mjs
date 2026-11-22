import assert from "node:assert/strict";
import { test } from "node:test";
import { declaredRedBaseline } from "../src/afkq/afkq-declaredred.mjs";

test("the declared baseline carries the host census so the container check can honour waivers", () => {
  const hostCensus = { runpath: { outcome: "pass" } };
  const b = declaredRedBaseline("/nonexistent", { sha: "a", verdict: "red", failing: [], hostCensus });
  assert.deepEqual(b.hostCensus, hostCensus);
  assert.deepEqual(declaredRedBaseline("/nonexistent", { sha: "a", failing: [] }).hostCensus, {});
});

test("a baseline without a host census falls back to the host baseline record", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { hostBaselineFor } = await import("../src/afkq/afkq-declaredred.mjs");
  const root = mkdtempSync(join(tmpdir(), "hb-"));
  assert.equal(hostBaselineFor(root, {}), null);
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle", "host-baseline.json"), JSON.stringify({ census: { runpath: { outcome: "pass" } } }));
  assert.deepEqual(hostBaselineFor(root, {}).record.census, { runpath: { outcome: "pass" } });
  assert.deepEqual(hostBaselineFor(root, { hostCensus: { a: { outcome: "pass" } } }).record.census, { a: { outcome: "pass" }, runpath: { outcome: "pass" } });
});

test("a partial host census is completed from the host baseline record", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { hostBaselineFor } = await import("../src/afkq/afkq-declaredred.mjs");
  const root = mkdtempSync(join(tmpdir(), "hb-"));
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle", "host-baseline.json"), JSON.stringify({ census: { runpath: { outcome: "pass" }, a: { outcome: "fail" } } }));
  assert.deepEqual(hostBaselineFor(root, { hostCensus: { a: { outcome: "pass" } } }).record.census, { runpath: { outcome: "pass" }, a: { outcome: "pass" } });
});

test("a not-run entry in the launch census does not erase a host pass on record", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { hostBaselineFor } = await import("../src/afkq/afkq-declaredred.mjs");
  const root = mkdtempSync(join(tmpdir(), "hb-"));
  mkdirSync(join(root, ".sandcastle"));
  writeFileSync(join(root, ".sandcastle", "host-baseline.json"), JSON.stringify({ census: { runpath: { outcome: "pass" } } }));
  assert.equal(hostBaselineFor(root, { hostCensus: { runpath: { outcome: "not-run" } } }).record.census.runpath.outcome, "pass");
  assert.equal(hostBaselineFor(root, { hostCensus: { runpath: { outcome: "fail" } } }).record.census.runpath.outcome, "fail");
});

test("a waived step that was not red at launch keeps its waiver when no host census names it", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { hostBaselineFor } = await import("../src/afkq/afkq-declaredred.mjs");
  const root = mkdtempSync(join(tmpdir(), "hb-"));
  writeFileSync(join(root, "probe-waivers.json"), JSON.stringify({ waivers: [{ step: "runpath", reason: "r", ticket: 1, expiry: "2999-01-01" }] }));
  assert.equal(hostBaselineFor(root, {}).record.census.runpath.outcome, "pass");
  assert.equal(hostBaselineFor(root, { steps: ["runpath"] }), null);
  assert.equal(hostBaselineFor(root, { hostCensus: { runpath: { outcome: "fail" } } }).record.census.runpath.outcome, "fail");
});
