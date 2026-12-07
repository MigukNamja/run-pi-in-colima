import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cpTree } from "../../harness/lib/cptree.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: "utf8", env: ENV });

function clone() {
  const base = mkdtempSync(join(tmpdir(), "hookwire-"));
  const remote = join(base, "remote.git");
  const dir = join(base, "clone");
  run("git", ["init", "-q", "--bare", remote], base);
  mkdirSync(join(dir, ".githooks"), { recursive: true });
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  cpTree(join(ROOT, "bin", "side-worktree.sh"), join(dir, "bin", "side-worktree.sh"));
  cpTree(join(ROOT, "bin", "afk-doctor.sh"), join(dir, "bin", "afk-doctor.sh"));
  cpTree(join(ROOT, "bin", "lib", "hookwire.sh"), join(dir, "bin", "lib", "hookwire.sh"));
  cpTree(join(ROOT, "bin", "lib", "boundedrun.sh"), join(dir, "bin", "lib", "boundedrun.sh"));
  cpTree(join(ROOT, "bin", "lib", "afkdoctorlib"), join(dir, "bin", "lib", "afkdoctorlib"), { recursive: true });
  const marker = join(base, "pre-push-ran");
  writeFileSync(join(dir, ".githooks", "pre-push"), `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(join(dir, ".githooks", "pre-push"), 0o755);
  run("git", ["init", "-q", "-b", "main"], dir);
  run("git", ["remote", "add", "origin", remote], dir);
  run("git", ["add", "-A"], dir);
  run("git", ["commit", "-q", "-m", "init"], dir);
  return { base, dir, marker };
}

const doctorHooks = (dir) => run("bash", ["bin/afk-doctor.sh", "check", "hooks"], dir);

test("#1215: a fresh clone is reported UNWIRED by afk-doctor check hooks", () => {
  const { base, dir } = clone();
  try {
    const r = doctorHooks(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /UNWIRED/);
    assert.match(r.stdout, /git config core\.hooksPath \.githooks/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("#1215: side-worktree.sh wires core.hooksPath for the clone and the worktree, and a push from the worktree runs pre-push", () => {
  const { base, dir, marker } = clone();
  try {
    const sw = run("bash", ["bin/side-worktree.sh", "t1"], dir);
    assert.equal(sw.status, 0, sw.stderr);
    const wt = join(dir, ".scratch", "t1");
    assert.equal(run("git", ["config", "--get", "core.hooksPath"], wt).stdout.trim(), ".githooks");
    assert.equal(doctorHooks(dir).status, 0);
    assert.equal(doctorHooks(wt).status, 0);
    assert.ok(!existsSync(marker));
    const push = run("git", ["push", "-q", "origin", "work/t1"], wt);
    assert.equal(push.status, 0, push.stderr);
    assert.ok(existsSync(marker), "pre-push must have run from the side worktree");
  } finally {
    run("git", ["worktree", "unlock", join(dir, ".scratch", "t1")], dir);
    rmSync(base, { recursive: true, force: true });
  }
});

test("#1215: a push from an unwired clone does not run pre-push, which is the failure the doctor reports", () => {
  const { base, dir, marker } = clone();
  try {
    assert.equal(run("git", ["push", "-q", "origin", "main"], dir).status, 0);
    assert.ok(!existsSync(marker));
    assert.equal(doctorHooks(dir).status, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
