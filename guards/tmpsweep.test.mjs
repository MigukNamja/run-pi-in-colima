import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scratchDir, sweepStale } from "../harness/lib/tmpsweep.mjs";

const CLOCK_MS = 1_700_000_000_000;

const age = (path, minutes) => {
  const t = new Date(CLOCK_MS - minutes * 60_000);
  utimesSync(path, t, t);
};

test("sweepStale removes old prefixed entries and keeps fresh and foreign ones", () => {
  const dir = mkdtempSync(join(tmpdir(), "tmpsweep-"));
  try {
    mkdirSync(join(dir, "vitoca-old"));
    writeFileSync(join(dir, "vitoca-old", "ca.key"), "k");
    mkdirSync(join(dir, "vitoca-fresh"));
    writeFileSync(join(dir, "other-old"), "x");
    age(join(dir, "vitoca-old"), 61);
    age(join(dir, "other-old"), 600);
    assert.equal(sweepStale("vitoca-", { dir, now: CLOCK_MS }), 1);
    assert.equal(existsSync(join(dir, "vitoca-old")), false);
    assert.equal(existsSync(join(dir, "vitoca-fresh")), true);
    assert.equal(existsSync(join(dir, "other-old")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scratchDir sweeps stale siblings then returns a new dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "tmpsweep-"));
  try {
    writeFileSync(join(dir, "afkqueue-old"), "x");
    age(join(dir, "afkqueue-old"), 120);
    const made = scratchDir("afkqueue-", { dir, now: CLOCK_MS });
    assert.equal(existsSync(made), true);
    assert.equal(existsSync(join(dir, "afkqueue-old")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
