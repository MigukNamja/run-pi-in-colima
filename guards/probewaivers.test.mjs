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

test("every committed waiver is well formed apart from its expiry date", () => {
  const read = parseWaivers(text, { nowMs: 0 });
  assert.deepEqual(read.refusals, []);
  for (const w of read.waivers) assert.ok(w.reason.length >= 20, `${w.step}: a waiver carries its why`);
});

test("the runpath waiver is container-only: it is honoured when the host passes and refused when the host does not", () => {
  const { waivers } = parseWaivers(text, { nowMs: Date.parse("2026-11-21T00:00:00Z") });
  const runpath = waivers.filter((w) => w.step === "runpath");
  assert.equal(runpath.length, 1, "the runpath waiver is unexpired on the day it was written");
  assert.equal(probeHostWaiverRefusals(runpath, { runpath: { outcome: "pass" } }).waivers.length, 1);
  for (const outcome of ["fail", "capability", "not-run"]) {
    const r = probeHostWaiverRefusals(runpath, { runpath: { outcome } });
    assert.equal(r.waivers.length, 0, `a host ${outcome} never excuses a container step`);
    assert.equal(r.refusals.length, 1);
  }
});

test("a host with no census entry for the step refuses the waiver — a step the host never ran proves nothing", () => {
  const { waivers } = parseWaivers(text, { nowMs: Date.parse("2026-11-21T00:00:00Z") });
  for (const census of [{}, undefined]) {
    const r = probeHostWaiverRefusals(waivers, census);
    assert.equal(r.waivers.length, 0);
    assert.match(r.refusals[0].why, /host has no pass/);
  }
});

test("an expired waiver is not a waiver", () => {
  const read = parseWaivers(text, { nowMs: Date.parse("2027-01-01T00:00:00Z") });
  assert.equal(read.waivers.length, 0);
  assert.match(read.refusals[0].why, /expired/);
});
