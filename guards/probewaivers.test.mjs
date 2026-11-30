import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseWaivers, probeHostWaiverRefusals } from "../afk-run/src/afkq/afkq-waivers.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const text = readFileSync(join(ROOT, "probe-waivers.json"), "utf8");
const SET = JSON.parse(readFileSync(join(ROOT, ".github", "scripts", "human-only-paths.json"), "utf8"));

test("probe-waivers.json is human-only, so no unattended session can excuse a container step", () => {
  assert.ok(SET.paths.some((e) => e.path === "probe-waivers.json"), "the waiver file is declared in human-only-paths.json");
});

const SAMPLE = JSON.stringify({ waivers: [{ step: "suite", reason: "the container cannot run this step at all", ticket: 905, expiry: "2026-12-20" }] });

test("every committed waiver is well formed apart from its expiry date", () => {
  const read = parseWaivers(text, { nowMs: 0 });
  assert.deepEqual(read.refusals, []);
  for (const w of read.waivers) assert.ok(w.reason.length >= 20, `${w.step}: a waiver carries its why`);
});

test("a container waiver is container-only: it is honoured when the host passes and refused when the host does not", () => {
  const { waivers } = parseWaivers(SAMPLE, { nowMs: Date.parse("2026-11-21T00:00:00Z") });
  const sample = waivers.filter((w) => w.step === "suite");
  assert.equal(sample.length, 1, "the sample waiver is unexpired on the day it was written");
  assert.equal(probeHostWaiverRefusals(sample, { suite: { outcome: "pass" } }).waivers.length, 1);
  for (const outcome of ["fail", "capability", "not-run"]) {
    const r = probeHostWaiverRefusals(sample, { suite: { outcome } });
    assert.equal(r.waivers.length, 0, `a host ${outcome} never excuses a container step`);
    assert.equal(r.refusals.length, 1);
  }
});

test("a host with no census entry for the step refuses the waiver — a step the host never ran proves nothing", () => {
  const { waivers } = parseWaivers(SAMPLE, { nowMs: Date.parse("2026-11-21T00:00:00Z") });
  for (const census of [{}, undefined]) {
    const r = probeHostWaiverRefusals(waivers, census);
    assert.equal(r.waivers.length, 0);
    assert.match(r.refusals[0].why, /host has no pass/);
  }
});

test("an expired waiver is not a waiver", () => {
  const read = parseWaivers(SAMPLE, { nowMs: Date.parse("2027-01-01T00:00:00Z") });
  assert.equal(read.waivers.length, 0);
  assert.match(read.refusals[0].why, /expired/);
});
