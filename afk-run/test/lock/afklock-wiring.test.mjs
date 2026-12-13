import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { acquireLock } from "../../src/afklock.mjs";
import { MOD, MAIN, lockFixture, lockPath, noTrapChild } from "./afklock-kit.mjs";

test("no-trap control: a trapless death leaves the lock behind (so lock-gone-after-exit proves the trap)", () => {
  const h = lockFixture();
  try {
    const r = noTrapChild(h.dir);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.equal(existsSync(lockPath(h.dir)), true, "without installTrapCleanup the lock dir survives process death");
  } finally {
    h.cleanup();
  }
});


test("the guard execs the shared preflight CLI — never a TypeScript reimplementation", () => {
  const src = readFileSync(MOD, "utf8");
  assert.match(src, /--preflight/, "the module must invoke the afksync.sh CLI mode");
  assert.match(src, /execFile/, "the preflight must be exec'd, not re-derived");
  assert.doesNotMatch(src, /git status --porcelain/, "the dirty/mid-merge/detached/locked checks live in afksync.sh alone");
  assert.doesNotMatch(src, /MERGE_HEAD/, "same — mid-merge classification is the launcher's module's job");
});

test("main.mts wiring: the import exists and the guard runs before the queue loop", () => {
  const src = readFileSync(MAIN, "utf8");
  const guardAt = src.indexOf("await startupGuard(");
  const runAt = src.indexOf("queueResult = await runQueue({");
  assert.ok(src.includes('from "./afklock.mjs"'), "main.mts must import the lock module");
  assert.ok(guardAt > -1, "main.mts must call startupGuard");
  assert.ok(runAt > -1, "main.mts must still launch the queue loop");
  assert.ok(guardAt < runAt, "the guard (shared preflight + single-flight lock) must run BEFORE the queue loop — the incident hole was the skipped launcher preflight");
  assert.match(src, /repoRoot: resolve\(import\.meta\.dirname, "\.\."\)/, "the guard is pinned to the repo root so the preflight's git calls land in the right tree");
});

test("#483 acquireFreshTake: a non-EEXIST mkdir failure is a crash, not a refusal", () => {
  const h = lockFixture();
  try {
    writeFileSync(join(h.dir, "just-a-file"), "x\n");
    assert.throws(() => acquireLock({ lockDir: join(h.dir, "just-a-file", "afk.lock"), repoDir: h.dir }), /ENOTDIR/);
  } finally {
    h.cleanup();
  }
});

test("#529 acquireLock: a dangling lock symlink refuses after both take attempts fail — the final unreadable-holder refusal", () => {
  const h = lockFixture();
  try {
    symlinkSync(join(h.dir, "gone-lock-target"), lockPath(h.dir));
    const r = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    assert.equal(r.acquired, false, "the symlink exists to mkdir, so both fresh takes lose");
    assert.equal(r.holder, null, "no holder is nameable — the link points at nothing");
    assert.match(r.message, /holder is unreadable/);
    assert.match(r.message, /held for 0s/);
    assert.equal(lstatSync(lockPath(h.dir)).isSymbolicLink(), true, "nothing was acquired, so nothing was removed — the dangling link survives");
    assert.equal(existsSync(`${lockPath(h.dir)}.stale-note.json`), false, "no stale note is written — there was no stale holder to record");
  } finally {
    h.cleanup();
  }
});
