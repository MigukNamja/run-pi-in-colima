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
 * the repo's REAL ignore files in throwaway repos: every literal entry (all
 * slashless since #353) must ignore a symlink of its name — live or dangling
 * target, the pattern test is name-based — real directories must stay ignored
 * at depth with anchoring preserved, and the ignore machinery must stay live
 * (a plain file must still be proposed). Re-adding a trailing slash fails
 * here instead of in a landed commit. Git invocations run with global/system
 * config neutralized so a host core.excludesFile cannot make a pin pass
 * vacuously (or fail) differently on another machine.
 */
const ROOT = resolve(import.meta.dirname, "..");

const GUARDED = [".gitignore", join(".sandcastle", ".gitignore")];
const SLASH_EXEMPT = new Set(["!core/"]);

function ignoreLines(ignoreFile) {
  return readFileSync(join(ROOT, ignoreFile), "utf8")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l !== "" && !l.startsWith("#"));
}

function literalEntries(ignoreFile) {
  return ignoreLines(ignoreFile).filter((l) => !l.startsWith("!"));
}

const ENTRIES = new Map(GUARDED.map((f) => [f, literalEntries(f)]));

function reincluded(ignoreFile) {
  return new Set(ignoreLines(ignoreFile).filter((l) => l.startsWith("!") && l.endsWith("/")).map((l) => l.slice(1, -1)));
}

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
  return (entry.startsWith("/") ? entry.slice(1) : entry).replace(/\[0-9\]/g, "0").replace(/[*?]/g, "x");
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
  test(`${ignoreFile}: no non-negated entry ends in a slash (exempt: ${[...SLASH_EXEMPT].join(", ")})`, () => {
    const slashed = ignoreLines(ignoreFile).filter((l) => l.endsWith("/") && !SLASH_EXEMPT.has(l));
    assert.deepEqual(slashed, [], "a trailing slash cannot match a symlink — the #351 trap");
  });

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

  test(`${ignoreFile}: every literal entry (#353 sweep; globs instantiated, [0-9] as 0 and other wildcards as x, negations skipped) ignores a symlink of its name — live and dangling`, () => {
    const dir = materialize(join(ROOT, ignoreFile));
    try {
      const liveTarget = join(tmpdir(), "gitignore-symlink-353-live-target");
      mkdirSync(liveTarget, { recursive: true });
      const paths = entries.map((entry) => {
        const path = worktreePath(entry);
        makeParents(dir, path);
        symlinkSync(entry === "node_modules" ? liveTarget : `/nonexistent-target-${path.replace(/\//g, "-")}`, join(dir, path));
        return path;
      });
      const probe = git(["check-ignore", "-v", ...paths], dir);
      assert.equal(probe.status, 0, `check-ignore must match every symlink: ${probe.stderr}`);
      const patternFor = new Map(
        probe.stdout
          .trimEnd()
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const tab = l.indexOf("\t");
            return [l.slice(tab + 1), l.slice(0, tab).replace(/^\.gitignore:\d+:/, "")];
          }),
      );
      for (const entry of entries) {
        const pattern = patternFor.get(worktreePath(entry));
        assert.notEqual(pattern, undefined, `check-ignore must match the symlink ${entry}`);
        assert.notEqual(pattern, `${entry}/`, "the directory-only trailing-slash form cannot match a symlink — this is the #351 trap");
        assert.equal(pattern, entry, `the matching pattern must be the slashless entry line for ${entry}`);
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
      const probes = [];
      const skipDirs = reincluded(ignoreFile);
      entries.filter((entry) => !skipDirs.has(entry)).forEach((entry) => {
        const path = worktreePath(entry);
        makeParents(dir, path);
        mkdirSync(join(dir, path), { recursive: true });
        writeFileSync(join(dir, path, "keep.txt"), "x\n");
        mustIgnore.push(`${path}/keep.txt`);
        const nestedPath = `packages/x/${path}/keep.txt`;
        mkdirSync(dirname(join(dir, nestedPath)), { recursive: true });
        writeFileSync(join(dir, nestedPath), "x\n");
        probes.push({ entry, own: `${path}/keep.txt`, nested: nestedPath, anchored: anchored(entry) });
        if (anchored(entry)) mustPropose.push(nestedPath);
        else mustIgnore.push(nestedPath);
      });
      const probe = git(["check-ignore", "-v", ...probes.flatMap((p) => [p.own, p.nested])], dir);
      const patternFor = new Map(
        probe.stdout
          .trimEnd()
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            const tab = l.indexOf("\t");
            return [l.slice(tab + 1), l.slice(0, tab).replace(/^\.gitignore:\d+:/, "")];
          }),
      );
      for (const p of probes) {
        assert.notEqual(patternFor.get(p.own), undefined, `the real directory ${p.entry} must stay ignored`);
        if (p.anchored) {
          assert.equal(patternFor.get(p.nested), undefined, `the anchored pattern ${p.entry} must not reach ${p.nested}`);
        } else {
          assert.notEqual(patternFor.get(p.nested), undefined, `the unanchored pattern ${p.entry} must still match at depth`);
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
