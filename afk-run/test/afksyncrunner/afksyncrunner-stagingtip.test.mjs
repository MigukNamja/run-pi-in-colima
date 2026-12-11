import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, REAL_GIT, greenGate, runSync, countOf } from "./afksyncrunner-kit.mjs";
import { runSyncInChildWithGitShim, movedMainFixture } from "./afksyncrunner-kit2.mjs";

const notFastForwardable = `echo "fatal: Not possible to fast-forward, aborting." >&2; exit 128`;

const branchMoveRefused = `if [ "$1" = "branch" ] && [ "$2" = "-f" ]; then echo "fatal: cannot force update the branch '${BRANCH}' checked out at '/somewhere/else'" >&2; exit 128; fi`;

test("#1795 main moves again before the rebased landing's fast-forward: the landing falls back with the staging branch still at the agent's tip, and the reconcile merges those commits", () => {
  const h = movedMainFixture();
  try {
    const originalTip = h.rev(BRANCH);
    const seenPath = join(h.dir, ".sandcastle", "branch-at-ff.txt");
    const counter = join(h.dir, ".ff-count.txt");
    const failLine = [
      `if [ "$1" = "merge" ] && [ "$2" = "--ff-only" ]; then`,
      `n=$(cat ${JSON.stringify(counter)} 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > ${JSON.stringify(counter)};`,
      `[ "$n" = "1" ] && { ${notFastForwardable}; };`,
      `'${REAL_GIT}' rev-parse ${BRANCH} >> ${JSON.stringify(seenPath)};`,
      `${notFastForwardable};`,
      "fi",
    ].join(" ");
    const { result, stderr } = runSyncInChildWithGitShim(h, greenGate, failLine);
    assert.equal(result.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(result.via, "reconcile", "the lost race falls back to the gated reconcile merge");
    assert.equal(readFileSync(seenPath, "utf8").trim(), originalTip, "the staging branch was never moved onto the rebased tip before the fast-forward was attempted");
    assert.match(stderr, /could not fast-forward/);
    assert.ok(stderr.includes(originalTip), `the fallback names the tip the branch keeps: ${stderr}`);
    const parents = h.git(["rev-list", "--parents", "-1", "main"]).stdout.trim().split(/\s+/);
    assert.equal(parents.length, 3, "the fallback lands a true merge commit");
    assert.equal(h.git(["rev-parse", "main^2"]).stdout.trim(), originalTip, "the merge's second parent is the agent's own tip, not the rebased one");
    assert.match(h.git(["log", "-1", "--format=%s", "main^2"]).stdout.trim(), /agent work/, "the agent's own commit is what reached main");
  } finally {
    h.cleanup();
  }
});

test("#1795 the staging branch cannot be moved onto the rebased tip once the host branch landed: the landing warns with both shas and keeps the branch instead of deleting it", () => {
  const h = movedMainFixture();
  try {
    const originalTip = h.rev(BRANCH);
    const mainBefore = h.rev("main");
    const { result, stderr } = runSyncInChildWithGitShim(h, greenGate, branchMoveRefused);
    assert.equal(result.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(result.via, "rebase", "the rebased landing itself took — only the branch move failed");
    assert.equal(result.deleted, false, "the branch is kept when it could not be moved onto the rebased tip");
    assert.equal(h.rev(BRANCH), originalTip, "the agent's tip survives on the branch, reachable by name");
    assert.equal(h.git(["merge-base", "--is-ancestor", mainBefore, "main"]).status, 0, "main fast-forwarded onto the rebased commit");
    assert.match(stderr, /WARNING/);
    assert.ok(stderr.includes(originalTip), `the warning names the tip the branch keeps: ${stderr}`);
    assert.match(stderr, /staging branch KEPT/);
  } finally {
    h.cleanup();
  }
});

test("#1795 the kept branch is not stranded by that landing: the next boundary re-rebases, git drops the already-upstream commit and the branch is cleaned up", async () => {
  const h = movedMainFixture();
  try {
    const first = runSyncInChildWithGitShim(h, greenGate, branchMoveRefused);
    assert.equal(first.result.outcome, "synced", `stderr: ${first.stderr}`);
    const mainAfterFirst = h.rev("main");
    const second = await runSync(h, { suiteGate: greenGate });
    assert.equal(second.r.outcome, "synced", `stderr: ${second.stderr}`);
    assert.equal(h.rev("main"), mainAfterFirst, "the second boundary lands nothing new — the work reached main once");
    assert.equal(countOf(h.git(["log", "--format=%s", "main"]).stdout, /agent work/g), 1, "no duplicated history");
    assert.equal(h.rev(BRANCH), null, "the branch is deleted once its commits are on main");
  } finally {
    h.cleanup();
  }
});