import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Seam: #351 — a trailing-slash ignore pattern matches directories only, and
 * git records symlinks as leaf 120000 entries without traversing them, so a
 * symlink named node_modules escaped `node_modules/` and `git add -A` in an
 * offline-validation worktree staged the link into a commit. These pins run
 * the repo's REAL ignore files in throwaway repos: a symlink of that name
 * (live or dangling target) must be ignored, real directories of that name
 * must stay ignored at depth, and the ignore machinery must stay live (a
 * plain file must still be proposed). Re-adding the trailing slash fails
 * here instead of in a landed commit. Git invocations run with global/system
 * config neutralized so a host core.excludesFile cannot make a pin pass
 * vacuously (or fail) differently on another machine.
 */
const ROOT = resolve(import.meta.dirname, "..");

function materialize(gitignoreSource) {
  const dir = mkdtempSync(join(tmpdir(), "gitignore-symlink-"));
  git(["init", "-q"], dir);
  writeFileSync(join(dir, ".gitignore"), readFileSync(gitignoreSource));
  return dir;
}

function git(args, cwd) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
}

for (const ignoreFile of [".gitignore", join(".sandcastle", ".gitignore")]) {
  const label = `${ignoreFile}: a symlink named node_modules is ignored`;

  test(`${label} (live target)`, () => {
    const dir = materialize(join(ROOT, ignoreFile));
    try {
      symlinkSync(join(tmpdir(), "gitignore-symlink-real-target"), join(dir, "node_modules"));
      const probe = git(["check-ignore", "-v", "node_modules"], dir);
      assert.equal(probe.status, 0, `check-ignore must match the symlink: ${probe.stderr}`);
      const pattern = probe.stdout.trimEnd().split("\t").pop();
      assert.notEqual(pattern, "node_modules/", "the directory-only trailing-slash form cannot match a symlink — this is the #351 trap");
      assert.equal(pattern, "node_modules");
      const add = git(["add", "-A", "--dry-run"], dir);
      assert.equal(add.status, 0);
      assert.ok(!/node_modules/.test(add.stdout), `add -A must not propose node_modules: ${add.stdout}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`${label} (dangling target)`, () => {
    const dir = materialize(join(ROOT, ignoreFile));
    try {
      symlinkSync("/nonexistent-target-351", join(dir, "node_modules"));
      const probe = git(["check-ignore", "-v", "node_modules"], dir);
      assert.equal(probe.status, 0, `check-ignore must match the dangling symlink: ${probe.stderr}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`${label}: real directories stay ignored at depth, machinery stays live`, () => {
    const dir = materialize(join(ROOT, ignoreFile));
    try {
      mkdirSync(join(dir, "packages", "x", "node_modules"), { recursive: true });
      writeFileSync(join(dir, "packages", "x", "node_modules", "keep.txt"), "x\n");
      const nested = git(["check-ignore", "-v", "packages/x/node_modules/keep.txt"], dir);
      assert.equal(nested.status, 0, `nested real node_modules must stay ignored: ${nested.stderr}`);
      writeFileSync(join(dir, "visible.txt"), "x\n");
      const add = git(["add", "-A", "--dry-run"], dir);
      assert.equal(add.status, 0);
      assert.match(add.stdout, /visible\.txt/, "control: the ignore machinery must still propose ordinary files");
      assert.ok(!/node_modules/.test(add.stdout), `add -A must not propose any node_modules path: ${add.stdout}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
