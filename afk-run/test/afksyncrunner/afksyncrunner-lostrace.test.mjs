import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, makeAfksyncrunnerFixture, runSync, plantCapture, greenGate } from "./afksyncrunner-kit.mjs";
import { runSyncInChildWithGitShim, commitLandedTicket, commitPendingTicket, greenDeepGate, existsDeep } from "./afksyncrunner-kit2.mjs";

test("#605 lost race after a clean rebase: exactly one rebase attempt, the boundary falls back and the gated reconcile merge lands it — the gate runs at most twice", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`], timeoutSecs: 5 };
    const cnt = join(h.dir, ".ff-count.txt");
    const failLine = `if [ "$1" = "merge" ] && [ "$2" = "--ff-only" ]; then n=$(cat ${JSON.stringify(cnt)} 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > ${JSON.stringify(cnt)}; if [ "$n" = "1" ]; then echo "fatal: Not possible to fast-forward, aborting." >&2; exit 128; fi; echo "simulated lost race" >&2; exit 1; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, gate, failLine);
    assert.equal(result.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(result.via, "reconcile", "the lost race falls back to the gated reconcile merge");
    assert.match(stderr, /could not fast-forward/);
    assert.match(stderr, /falls back to the gated reconcile merge/);
    const parents = h.git(["rev-list", "--parents", "-1", "main"]).stdout.trim().split(/\s+/);
    assert.equal(parents.length, 3, "the fallback lands a true merge commit");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.ok(marks.length >= 1 && marks.length <= 2, `the whole-tree gate judged the publishable tree at most twice: ${marks.length}`);
    assert.equal(marks[marks.length - 1], h.git(["rev-parse", "main^{tree}"]).stdout.trim(), "the last judged tree is the landed tree");
    assert.equal(h.rev(BRANCH), null, "the branch is deleted after the fallback lands");
  } finally {
    h.cleanup();
  }
});

test("#605 the deep gate runs on the crossing publish through the rebase path — the rebased tree is what the deep test judges", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    for (const n of [201, 202, 203, 204]) commitLandedTicket(h, n);
    commitPendingTicket(h, 205);
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath) });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, `the deep gate ran exactly once for this landing: ${stderr}`);
    const landedTree = h.git(["rev-parse", "main^{tree}"]).stdout.trim();
    assert.equal(marks[0], landedTree, "the deep gate tests the publishable tree — the rebased tree on the rebase path");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-deep-pass.json"), "utf8"));
    assert.equal(rec.tree, landedTree, "the deep pass records the rebased tree");
    assert.equal(rec.head, mainBefore, "the deep pass records the frozen main tip it was tested against");
    assert.equal(existsDeep(h, "deepRequired"), false, "the pass clears the deepRequired marker");
  } finally {
    h.cleanup();
  }
});

test("#605 a red deep gate refuses the rebase landing fail-closed — the staging branch stays at its pre-rebase tip", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    for (const n of [201, 202, 203, 204]) commitLandedTicket(h, n);
    const tip = commitPendingTicket(h, 205);
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const gate = { argv: ["false"], minTickets: 5, timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing landed");
    assert.equal(h.rev(BRANCH), tip, "the refused rebase leaves the branch at its pre-rebase tip");
    assert.equal(existsDeep(h, "deepRequired"), true, "the marker stands — the requirement survives the refusal");
  } finally {
    h.cleanup();
  }
});

test("#605 pass reuse keys on the tree oid: a stale tip with the same tree authorizes the rebase landing, a different tree never does", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn("shared.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const base = h.git(["merge-base", "main", BRANCH]).stdout.trim();
    const wt = join(h.dir, "tmp", "rebase-probe");
    h.git(["worktree", "add", "--detach", wt, tip]);
    h.git(["-C", wt, "rebase", "--onto", mainBefore, base]);
    const rebasedTree = h.git(["-C", wt, "rev-parse", "HEAD^{tree}"]).stdout.trim();
    h.git(["worktree", "remove", "--force", wt]);
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`], timeoutSecs: 5 };
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), JSON.stringify({ tip: "f".repeat(40), head: mainBefore, tree: rebasedTree, testedAt: "2026-01-01T00:00:00.000Z" }));
    plantCapture(h, rebasedTree);
    const first = await runSync(h, { suiteGate: gate });
    assert.equal(first.r.outcome, "synced", `stderr: ${first.stderr}`);
    assert.equal(first.r.via, "rebase");
    assert.match(first.stderr, /reuses the recorded whole-tree pass/, "the reuse line announces the recorded pass");
    assert.ok(!existsSync(marksPath), "the gate never re-ran — the recorded tree is exactly the rebased tree");
    assert.equal(h.git(["rev-parse", "main^{tree}"]).stdout.trim(), rebasedTree, "main holds exactly the rebased tree — a rebase mints a fresh commit (its committer timestamp is the wall clock), so the tree, never the oid, is the identity the reuse claim carries");
    assert.equal(h.git(["rev-parse", "main^"]).stdout.trim(), mainBefore, "main fast-forwarded onto one new commit on the old tip — no merge commit");
    assert.notEqual(h.rev("main"), tip, "the staging tip was never landed as-is");
    assert.equal(first.r.rebaseFrom, tip, "the mapping still names the pre-rebase tip — reuse never hides the rewrite");
  } finally {
    h.cleanup();
  }
});
