import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "../../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "doctor-wt-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  cpTree(join(ROOT, "bin", "afk-doctor.sh"), join(dir, "bin", "afk-doctor.sh"));
  cpTree(join(ROOT, "bin", "lib", "afkdoctorlib"), join(dir, "bin", "lib", "afkdoctorlib"), { recursive: true });
  cpTree(join(ROOT, "bin", "lib", "boundedrun.sh"), join(dir, "bin", "lib", "boundedrun.sh"));
  const git = (argv) => spawnSync("git", argv, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  git(["init", "-q"]);
  git(["commit", "-q", "--allow-empty", "-m", "init"]);
  return { dir, git };
}

const doctor = (dir) => spawnSync("bash", ["bin/afk-doctor.sh", "check", "worktrees"], { cwd: dir, encoding: "utf8" });

test("#693: every registered worktree resolving is OK", () => {
  const { dir } = repo();
  try {
    const r = doctor(dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /OK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#693: a registered worktree whose path cannot be statted is reported for repair, never prune", () => {
  const { dir, git } = repo();
  try {
    const wt = join(dir, "wt-gone");
    assert.equal(git(["worktree", "add", "-q", "-b", "x", wt]).status, 0);
    rmSync(wt, { recursive: true, force: true });
    const r = doctor(dir);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /REPAIR/);
    assert.ok(r.stdout.includes(wt));
    assert.match(r.stdout, /git worktree repair/);
    assert.match(r.stdout, /Never prune the worktree list/);
    assert.ok(git(["worktree", "list", "--porcelain"]).stdout.includes(wt), "the registration is untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
