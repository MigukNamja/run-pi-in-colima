import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, makeAfksyncrunnerFixture, runSync, syncedSuiteGate } from "./afksyncrunner-kit.mjs";
import { runSyncInChildWithGitShim, movedMainFixture } from "./afksyncrunner-kit2.mjs";

test("#529 reconcile plumbing: a failed read-only merge pre-check (git merge-tree) refuses fail-closed before any merge", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then exit 1; fi
if [ "$1" = "merge-tree" ]; then echo "merge-tree: simulated plumbing failure" >&2; exit 128; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, syncedSuiteGate, failLine);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "plumbing", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /read-only merge pre-check \(git merge-tree\) failed/);
    assert.match(stderr, /merge-tree: simulated plumbing failure/);
    assert.match(stderr, /will not attempt a real merge without a clean pre-check \(fail closed\)/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcile plumbing: a failed commit-tree refuses fail-closed — the merged tree is never materialized", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then exit 1; fi
if [ "$1" = "commit-tree" ]; then echo "commit-tree: simulated plumbing failure" >&2; exit 128; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, syncedSuiteGate, failLine);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "plumbing", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /materializing the merged tree for the whole-tree gate \(git commit-tree\) failed/);
    assert.match(stderr, /commit-tree: simulated plumbing failure/);
    assert.match(stderr, /no merge was attempted/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcile plumbing: a failed worktree checkout refuses fail-closed — git's real output is the diagnosis", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const { result, stderr } = runSyncInChildWithGitShim(h, syncedSuiteGate, `if [ "$1" = "worktree" ] && [ "$2" = "add" ]; then echo "worktree add: simulated plumbing failure" >&2; exit 128; fi`);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "plumbing", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /checking out the publishable tree into a throwaway worktree failed/);
    assert.match(stderr, /worktree add: simulated plumbing failure/);
    assert.match(stderr, /no merge was attempted/);
  } finally {
    h.cleanup();
  }
});

test("#529 gated reconcile: a suite gate with no test command refuses fail-closed — no untested tree ever lands", async () => {
  const h = movedMainFixture();
  try {
    const tip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: [], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(r.detail, "suite gate misconfigured");
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /the whole-tree gate is misconfigured \(no test command\)/);
    assert.match(stderr, /fail closed: no untested tree ever lands/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcileFailedFf: a tree dirtied after the first preflight refuses at the re-check — the merge is never attempted dirty", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn("base.txt");
    writeFileSync(join(h.dir, "base.txt"), "main side\n");
    h.git(["add", "base.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const dirtGate = { argv: ["sh", "-c", "printf 'dirt\\n' >> base.txt"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { shapeGate: dirtGate, suiteGate: syncedSuiteGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "preflight", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), mainBefore, "main untouched");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /uncommitted changes in this clone/);
    assert.match(stderr, /commits are safe on staging/);
  } finally {
    h.cleanup();
  }
});

test("#529 reconcileFailedFf: a merge failure the classifier does not recognize refuses as unknown, git's real output attached", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn("collide.txt");
    writeFileSync(join(h.dir, "collide.txt"), "untracked on main\n");
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: syncedSuiteGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "unknown", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "main untouched — the merge never started");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /merge failed for an unrecognized reason/);
    assert.match(stderr, /untracked working tree files would be overwritten/, "git's real output reaches the guide, not a swallow");
    assert.match(stderr, /work through the steps under it by hand/);
  } finally {
    h.cleanup();
  }
});
