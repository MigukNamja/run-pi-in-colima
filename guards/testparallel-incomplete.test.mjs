import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cleanFixtureEnv } from "../.github/scripts/suiteclone.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../harness/lib/spawnbackstop.mjs";

const SCRIPT = resolve(import.meta.dirname, "..", "scripts", "test-parallel.mjs");

test("test-parallel: shards that die before running any test are reported as files not run", () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-incomplete-"));
  try {
    mkdirSync(join(dir, "test"));
    for (const n of ["a", "b"]) writeFileSync(join(dir, "test", `${n}.test.mjs`), "import 'node:test';\n");
    const env = cleanFixtureEnv();
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, [SCRIPT, "--no-such-node-flag", "test/*.test.mjs"], { cwd: dir, env, encoding: "utf8", timeout: spawnBackstopMs() });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /INCOMPLETE — 2 files not run \(shard (A: 1, shard B: 1|B: 1, shard A: 1)\)/);
    assert.match(r.stdout, /# INCOMPLETE: 2 files not run/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test-parallel: a caller-supplied --test-reporter=tap (npm test -- --test-reporter=tap) still runs every file", () => {
  const dir = mkdtempSync(join(tmpdir(), "tp-tapflag-"));
  try {
    mkdirSync(join(dir, "test"));
    for (const n of ["a", "b"]) writeFileSync(join(dir, "test", `${n}.test.mjs`), "import { test } from 'node:test';\ntest('t', () => {});\n");
    const env = cleanFixtureEnv();
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, [SCRIPT, "test/*.test.mjs", "--test-reporter=tap"], { cwd: dir, env, encoding: "utf8", timeout: spawnBackstopMs() });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /INCOMPLETE/);
    assert.deepEqual(r.stdout.match(/^# tests \d+$/gm), ["# tests 1", "# tests 1"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
