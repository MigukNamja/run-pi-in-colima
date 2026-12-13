import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * Seam: #2035 — bin/lib/worktreeprovision.sh stages a copy of the host's
 * node_modules at $PWD/.node_modules.provision.XXXXXX and moves it into place
 * from there, so a worktree with a provision in flight holds a second copy of
 * every dependency at its own root. No entry matched that directory, so every
 * consumer of `git status` read it as the agent's work: the on-edit extension
 * (`.pi/extensions/onedit/run.ts`, whose changedFiles runs exactly the command
 * pinned here) handed 3374 dependency paths to its checks, appended the
 * findings to a tool result, and the next request asked for 437271 tokens
 * against a 131071 limit. These pins run the repo's REAL ignore file in a
 * throwaway repo, as guards/gitignore-core.test.mjs does for #1398, and assert
 * the directory is invisible to `git status --untracked-files=all` while an
 * ordinary file beside it is still proposed — plus a census over the tracked
 * paths, so the entry cannot already be hiding something committed.
 */
const ROOT = resolve(import.meta.dirname, "..");
const GITIGNORE = join(ROOT, ".gitignore");
const CENSUS = /(^|\/)\.node_modules\.provision\.[A-Za-z0-9]+/;

const STAGED = [
  join(".node_modules.provision.xqbEB5", "nm", "typebox", "build", "value", "codec", "has.mjs"),
  join(".node_modules.provision.xqbEB5", "nm", "@ai-hero", "sandcastle", "dist", "index.mjs"),
  join("nested", ".node_modules.provision.xqbEB5", "nm", "a.mjs"),
];
const CONTROL = ["visible.mjs", join("src", "index.mjs")];

function git(args, cwd) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "gitignore-provision-"));
  git(["init", "-q"], dir);
  writeFileSync(join(dir, ".gitignore"), readFileSync(GITIGNORE));
  for (const path of [...STAGED, ...CONTROL]) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), "x\n");
  }
  return dir;
}

function status(dir) {
  const r = git(["status", "--porcelain", "-z", "--untracked-files=all"], dir);
  assert.equal(r.status, 0, `git status must run in the fixture: ${r.stderr}`);
  return r.stdout.split("\0").filter(Boolean).map((entry) => entry.slice(3));
}

function proposed(dir) {
  const r = git(["add", "-A", "--dry-run"], dir);
  assert.equal(r.status, 0, `git add -A must run clean in the fixture: ${r.stderr}`);
  return r.stdout;
}

test("#2035: the staging directory is invisible to the command the on-edit extension runs, at depth too", () => {
  const dir = fixture();
  try {
    const listed = status(dir);
    for (const staged of STAGED) {
      assert.ok(!listed.includes(staged), `git status must NOT name ${staged} — the on-edit extension reads this output as the agent's own edits`);
      assert.ok(
        git(["check-ignore", "-v", staged], dir).status === 0,
        `check-ignore must match ${staged} — a provision can be in flight in any worktree, not only the root one`,
      );
    }
    for (const control of CONTROL) {
      assert.ok(listed.includes(control), `control: an ordinary edit must still be named, or the entry is hiding real work`);
    }
    const add = proposed(dir);
    for (const control of CONTROL) {
      assert.match(add, new RegExp(`(^|\\n)add '${control}'(\\n|$)`), `add -A must still propose ${control}`);
    }
    assert.ok(!CENSUS.test(add.replace(/'/g, "")), `add -A must not propose a staging path, got:\n${add}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2035: no tracked path collides, so the entry cannot already be hiding something", () => {
  const r = spawnSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files: ${r.stderr}`);
  const collisions = r.stdout.split("\n").filter((p) => p && CENSUS.test(p));
  assert.deepEqual(collisions, [], `these tracked paths match the new ignore pattern, so it would silently un-ignore committed files: ${collisions.join(", ")}`);
});