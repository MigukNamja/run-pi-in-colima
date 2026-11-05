import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";

/**
 * Seam: #351/#353 — a trailing-slash ignore pattern matches directories only,
 * and git records symlinks as leaf 120000 entries without traversing them, so
 * a symlink named node_modules escaped `node_modules/` and `git add -A` in an
 * offline-validation worktree staged the link into a commit. These pins run
 * the repo's REAL ignore files in throwaway repos: every directory entry (all
 * slashless since #353) must ignore a symlink of its name — live or dangling
 * target, the pattern test is name-based — real directories must stay ignored
 * at depth with anchoring preserved, and the ignore machinery must stay live
 * (a plain file must still be proposed). Re-adding a trailing slash fails
 * here instead of in a landed commit. Git invocations run with global/system
 * config neutralized so a host core.excludesFile cannot make a pin pass
 * vacuously (or fail) differently on another machine.
 */
const ROOT = resolve(import.meta.dirname, "..");

const ENTRIES = new Map([
  [".gitignore", [
    "node_modules",
    ".venv",
    ".vscode",
    ".scratch",
    "tmp",
    "afk.lock",
    "docs/research",
    "/.pi/agents",
    "/coverage",
  ]],
  [join(".sandcastle", ".gitignore"), [
    "node_modules",
    "logs",
    "worktrees",
    "outbox",
    "pi-sessions",
    "chief",
    "ssh",
  ]],
]);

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

function worktreePath(entry) {
  return entry.startsWith("/") ? entry.slice(1) : entry;
}

function anchored(entry) {
  return entry.startsWith("/") || entry.slice(1).includes("/");
}

function makeParents(dir, path) {
  const parent = path.split("/").slice(0, -1).join("/");
  if (parent) mkdirSync(join(dir, parent), { recursive: true });
}

function reportedPattern(probe) {
  return probe.stdout.trimEnd().split("\t")[0].replace(/^\.gitignore:\d+:/, "");
}

for (const [ignoreFile, entries] of ENTRIES) {
  test(`${ignoreFile}: a symlink named node_modules is ignored (the #351 incident, live target)`, () => {
    const dir = materialize(join(ROOT, ignoreFile));
    try {
      symlinkSync(join(tmpdir(), "gitignore-symlink-real-target"), join(dir, "node_modules"));
      const probe = git(["check-ignore", "-v", "node_modules"], dir);
      assert.equal(probe.status, 0, `check-ignore must match the symlink: ${probe.stderr}`);
      const pattern = reportedPattern(probe);
      assert.notEqual(pattern, "node_modules/", "the directory-only trailing-slash form cannot match a symlink — this is the #351 trap");
      assert.equal(pattern, "node_modules");
      const add = git(["add", "-A", "--dry-run"], dir);
      assert.equal(add.status, 0);
      assert.ok(!/node_modules/.test(add.stdout), `add -A must not propose node_modules: ${add.stdout}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`${ignoreFile}: every directory entry (#353 sweep) ignores a symlink of its name — live and dangling`, () => {
    const dir = materialize(join(ROOT, ignoreFile));
    try {
      const liveTarget = join(tmpdir(), "gitignore-symlink-353-live-target");
      mkdirSync(liveTarget, { recursive: true });
      const paths = [];
      for (const entry of entries) {
        const path = worktreePath(entry);
        makeParents(dir, path);
        symlinkSync(entry === "node_modules" ? liveTarget : `/nonexistent-target-${path.replace(/\//g, "-")}`, join(dir, path));
        const probe = git(["check-ignore", "-v", path], dir);
        assert.equal(probe.status, 0, `check-ignore must match the symlink ${entry}: ${probe.stderr}`);
        const pattern = reportedPattern(probe);
        assert.notEqual(pattern, `${entry}/`, "the directory-only trailing-slash form cannot match a symlink — this is the #351 trap");
        assert.equal(pattern, entry, `the matching pattern must be the slashless entry line for ${entry}`);
        paths.push(path);
      }
      const add = git(["add", "-A", "--dry-run"], dir);
      assert.equal(add.status, 0);
      const negative = new RegExp(`(^|\\n)add '(?:${paths.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})'(\\n|$)`);
      assert.doesNotMatch(add.stdout, negative, `add -A must not propose any ignored symlink: ${add.stdout}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test(`${ignoreFile}: real directories stay ignored at depth, anchoring preserved, machinery live`, () => {
    const dir = materialize(join(ROOT, ignoreFile));
    try {
      const mustIgnore = [];
      const mustPropose = [];
      for (const entry of entries) {
        const path = worktreePath(entry);
        makeParents(dir, path);
        mkdirSync(join(dir, path), { recursive: true });
        writeFileSync(join(dir, path, "keep.txt"), "x\n");
        const own = git(["check-ignore", "-v", `${path}/keep.txt`], dir);
        assert.equal(own.status, 0, `the real directory ${entry} must stay ignored: ${own.stderr}`);
        mustIgnore.push(`${path}/keep.txt`);
        const nestedPath = `packages/x/${path}/keep.txt`;
        mkdirSync(dirname(join(dir, nestedPath)), { recursive: true });
        writeFileSync(join(dir, nestedPath), "x\n");
        const nested = git(["check-ignore", "-v", nestedPath], dir);
        if (anchored(entry)) {
          assert.equal(nested.status, 1, `the anchored pattern ${entry} must not reach ${nestedPath}`);
          mustPropose.push(nestedPath);
        } else {
          assert.equal(nested.status, 0, `the unanchored pattern ${entry} must still match at depth: ${nested.stderr}`);
          mustIgnore.push(nestedPath);
        }
      }
      writeFileSync(join(dir, "visible.txt"), "x\n");
      const add = git(["add", "-A", "--dry-run"], dir);
      assert.equal(add.status, 0);
      assert.match(add.stdout, /visible\.txt/, "control: the ignore machinery must still propose ordinary files");
      const escaped = (p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const proposal = (list) => new RegExp(`(^|\\n)add '(?:${list.map(escaped).join("|")})'(\\n|$)`);
      assert.doesNotMatch(add.stdout, proposal(mustIgnore), `add -A must not propose any ignored path: ${add.stdout}`);
      for (const p of mustPropose) {
        assert.match(add.stdout, proposal([p]), `the un-ignored anchored lookalike ${p} must still be proposed: ${add.stdout}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
