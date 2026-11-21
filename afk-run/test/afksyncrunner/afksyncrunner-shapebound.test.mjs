import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, redShapeGate, fixture, runSync, runSyncInChild, countOf, greenGate } from "./afksyncrunner-kit.mjs";

test("a wedged shape gate is killed at the hard bound — a refusal, never a silent hang", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn();
    const gate = { argv: ["sleep", "30"], timeoutSecs: 2 };
    const t0 = Date.now();
    const { r, stderr } = await runSync(h, { shapeGate: gate });
    assert.ok(Date.now() - t0 < 20000, `the bound must actually fire (took ${Date.now() - t0}ms)`);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "shape");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
    assert.match(stderr, /exceeded the hard 2s bound/);
  } finally {
    h.cleanup();
  }
});

test("a staging branch with nothing ahead of HEAD (up-to-date landing) never runs the shape gate — there is nothing to judge", async () => {
  const h = fixture();
  try {
    const base = h.rev("main");
    h.git(["branch", BRANCH, base]);
    const { r, stderr } = await runSync(h, { shapeGate: redShapeGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.commits, 0);
    assert.doesNotMatch(stderr, /shape gate/, "no commits ahead — no gate run, so even a red gate cannot refuse an empty landing");
  } finally {
    h.cleanup();
  }
});

test("#263 RC-1 preflight refusal: the named repair reaches the parent's stderr exactly once (indented), never raw; e.stderr stays populated", async () => {
  const h = fixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "base.txt"), "dirtied during the run\n");
    const { result, stderr } = runSyncInChild(h);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "preflight");
    assert.ok(result.detail.includes("uncommitted changes in this clone"), `detail: ${result.detail}`);
    assert.equal(countOf(stderr, /end-of-run sync refused/g), 1, `refusal header once, whole stderr:\n${stderr}`);
    assert.equal(countOf(stderr, /uncommitted changes in this clone/g), 1, `the repair appears once, whole stderr:\n${stderr}`);
    assert.match(stderr, /^ {4}uncommitted changes in this clone/m, "the one occurrence is the guide's indented relay");
    assert.doesNotMatch(stderr, /^uncommitted changes in this clone/m, "the raw child-stream dup at column 0 is the #263 leak — gone");
  } finally {
    h.cleanup();
  }
});

test("non-ff the boundary cannot reconcile (a true conflict): classified non-ff, git's real output shown, branch survives, no MERGE_HEAD", async () => {
  const h = fixture();
  try {
    const tip = h.commitOn("moved.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainTip = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "non-ff", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
    assert.equal(h.rev(BRANCH), tip, "the refused rebase leaves the branch at its pre-rebase tip — never a half-rebased state");
    assert.equal(h.rev("main"), mainTip, "main is untouched — the conflict refused before any merge");
    const mid = h.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    assert.notEqual(mid.status, 0, "no merge is left in progress after the refusal");
    assert.match(stderr, /conflict/, "the conflict reaches the guide");
    assert.match(stderr, /did not apply cleanly/, "the rebase's conflict reaches the guide before the fallback");
    assert.match(stderr, /falls back to the gated reconcile merge/, "one rebase attempt per boundary — the divergence is named");
    assert.match(stderr, /main moved during the run|merge by hand/);
    assert.match(stderr, /never force-merges/, "the boundary rebases its own branch — the ban is on rewriting main");
  } finally {
    h.cleanup();
  }
});

test("non-ff with a refusing gate (cold dependency cache): the suite-gate cell refuses, npm's real output shown, branch survives", async () => {
  const h = fixture();
  try {
    writeFileSync(join(h.dir, "package-lock.json"), "{}\n");
    h.git(["add", "package-lock.json"]);
    h.git(["commit", "-q", "-m", "lockfile"]);
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h);
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
    assert.equal(h.rev("main"), mainBefore, "main untouched — no untested tree ever lands");
    assert.match(stderr, /no cached dependencies for this lockfile/);
    assert.match(stderr, /afksync-mergedtree\.mjs/);
  } finally {
    h.cleanup();
  }
});
