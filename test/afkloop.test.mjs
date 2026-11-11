import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPT = join(ROOT, "bin", "afk-loop.sh");

const STUB = `#!/usr/bin/env bash
set -euo pipefail
n=$(($(wc -l < "$AFKLOOP_RECORD") + 1))
printf '%d\\n' "$n" >> "$AFKLOOP_RECORD"
case ":\${AFKLOOP_FAIL_AT:-}:" in
  *":$n:"*|*":all:"*) exit 7 ;;
esac
exit 0
`;

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "afkloop-"));
  mkdirSync(join(dir, "bin"), { recursive: true });
  copyFileSync(SCRIPT, join(dir, "bin", "afk-loop.sh"));
  writeFileSync(join(dir, "bin", "afk.sh"), STUB);
  chmodSync(join(dir, "bin", "afk-loop.sh"), 0o755);
  chmodSync(join(dir, "bin", "afk.sh"), 0o755);
  const record = join(dir, "calls");
  writeFileSync(record, "");
  return { dir, record };
}

function runLoop(fixture, extraEnv = {}) {
  const r = spawnSync("bash", [join(fixture.dir, "bin", "afk-loop.sh")], {
    cwd: fixture.dir,
    encoding: "utf8",
    env: { ...process.env, AFKLOOP_RECORD: fixture.record, ...extraEnv },
  });
  const calls = readFileSync(fixture.record, "utf8").split("\n").filter(Boolean);
  return { ...r, calls };
}

test("bin/afk-loop.sh launches bin/afk.sh exactly 20 times and exits 0 when all pass", () => {
  const fixture = makeRepo();
  try {
    const r = runLoop(fixture);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.calls,
      Array.from({ length: 20 }, (_, i) => String(i + 1)),
      "the loop must run exactly 20 iterations",
    );
    assert.match(r.stdout, /all 20 runs finished/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("bin/afk-loop.sh keeps the loop alive after a failed run and exits nonzero", () => {
  const fixture = makeRepo();
  try {
    const r = runLoop(fixture, { AFKLOOP_FAIL_AT: "7" });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.calls.length, 20, "a failed run must not shorten the loop");
    assert.match(r.stdout, /1 of 20 runs failed/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});

test("bin/afk-loop.sh counts every failure when all 20 runs fail", () => {
  const fixture = makeRepo();
  try {
    const r = runLoop(fixture, { AFKLOOP_FAIL_AT: "all" });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.calls.length, 20);
    assert.match(r.stdout, /20 of 20 runs failed/);
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true });
  }
});
