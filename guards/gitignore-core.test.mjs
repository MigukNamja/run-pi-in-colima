import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Seam: #1398 — the sandbox sets core_pattern to the bare name `core` with
 * `ulimit -c` unlimited, so any process dying by signal writes a full memory
 * image into its own working directory: the worktree root for the suite and the
 * gates. autosaveCommit stages with a plain `git add -A` and commits with
 * `--no-verify`, so the ignore file is the only layer between a crash artifact
 * and a commit — and a core is the crashed process's whole environment and heap.
 * Two ~51 MiB node cores reached the branch that way before an entry existed.
 *
 * The patterns are slashless so a dump reached at any depth is caught, which is
 * also what makes `!core/` load-bearing: slashless `core` matches a SOURCE
 * directory named `core`, and silently hiding `src/core/` from `git add -A` is a
 * worse failure than the dump. These pins run the repo's REAL ignore file in
 * throwaway repos and assert both sides of that boundary, so neither the
 * patterns nor the negation can be edited away — and a census over the tracked
 * paths, so the entries cannot already be hiding something. Git invocations run
 * with global/system config neutralized, as in gitignore-symlink.test.mjs, so a
 * host core.excludesFile cannot make a pin pass vacuously.
 *
 * The two sets live in separate fixtures on purpose: a dump FILE named `core`
 * and a source DIRECTORY named `core` cannot coexist at one path, so each side
 * of the boundary is materialised on its own and pinned alone.
 */
const ROOT = resolve(import.meta.dirname, "..");
const GITIGNORE = join(ROOT, ".gitignore");

const DUMPS = ["core", "core.12345", join("deep", "a", "core")];
const SOURCES = [
  join("src", "core", "index.mjs"),
  join("core", "inner", "a.mjs"),
  join("deep", "b", "core", "keep.mjs"),
];
const CONTROL = "visible.txt";
const DUMP_CENSUS = /(^|\/)core(\.[0-9]+)?$/;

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

function fixture(paths) {
  const dir = mkdtempSync(join(tmpdir(), "gitignore-core-"));
  git(["init", "-q"], dir);
  writeFileSync(join(dir, ".gitignore"), readFileSync(GITIGNORE));
  for (const path of [...paths, CONTROL]) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), "x\n");
  }
  return dir;
}

function ignored(dir, path) {
  return git(["check-ignore", "-v", path], dir).status === 0;
}

function proposed(dir) {
  const r = git(["add", "-A", "--dry-run"], dir);
  assert.equal(r.status, 0, `git add -A must run clean in the fixture: ${r.stderr}`);
  return r.stdout;
}

test("#1398: a core dump is ignored at the root and at depth — the pattern is slashless", () => {
  const dir = fixture(DUMPS);
  try {
    for (const dump of DUMPS) {
      assert.ok(
        ignored(dir, dump),
        `check-ignore must match the crash artifact ${dump} — a dump written at depth is ` +
          `staged by the same plain \`git add -A\` autosaveCommit runs, so the pattern has to be ` +
          `slashless, not anchored to the root`,
      );
    }
    for (const dump of DUMPS) {
      assert.ok(
        !new RegExp(`(^|\\n)add '${dump.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'(\\n|$)`).test(proposed(dir)),
        `add -A must not propose the crash artifact ${dump}`,
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1398: a source directory named core stays visible — !core/ is load-bearing, not decorative", () => {
  const dir = fixture(SOURCES);
  try {
    for (const source of SOURCES) {
      assert.ok(!ignored(dir, source), `check-ignore must NOT match the real source path ${source} — the negation is what keeps a directory named core committable`);
    }
    const listed = proposed(dir);
    for (const source of SOURCES) {
      assert.match(
        listed,
        new RegExp(`(^|\\n)add '${source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'(\\n|$)`),
        `add -A must still propose ${source} — dropping !core/ would hide a source directory named core from every commit, silently`,
      );
    }
    assert.match(listed, new RegExp(`add '${CONTROL}'`), "control: the ignore machinery must still propose ordinary files");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#1398: no tracked path collides, so the entries cannot already be hiding something", () => {
  const r = spawnSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files: ${r.stderr}`);
  const collisions = r.stdout.split("\n").filter((p) => p && DUMP_CENSUS.test(p));
  assert.deepEqual(
    collisions,
    [],
    `these tracked paths match the new ignore patterns, so the entries would silently un-ignore committed files: ${collisions.join(", ")}`,
  );
});