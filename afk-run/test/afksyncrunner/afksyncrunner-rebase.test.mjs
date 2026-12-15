import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, makeAfksyncrunnerFixture, runSync, greenGate } from "./afksyncrunner-kit.mjs";
import { runSyncInChildWithGitShim } from "./afksyncrunner-kit2.mjs";

describe("#605 the rebase path (clean non-ff, suite green): the branch rebases onto main's frozen tip and main fast-forwards — no merge commit, mapping reported, branch deleted, worktree gone", () => {
  let h, tip, mainBefore, head, ran;
  before(async () => {
    h = makeAfksyncrunnerFixture();
    tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    mainBefore = h.rev("main");
    ran = await runSync(h, { suiteGate: greenGate });
    head = h.rev("main");
  });
  after(() => h?.cleanup());

  it("lands via the gated rebase path", () => {
    assert.equal(ran.r.outcome, "synced", `stderr: ${ran.stderr}`);
    assert.equal(ran.r.kind, null);
    assert.equal(ran.r.via, "rebase", "the clean non-ff lands via the gated rebase path");
    assert.equal(ran.r.rebaseFrom, tip, "the mapping names the pre-rebase tip");
    assert.equal(ran.r.deleted, true);
    assert.equal(h.rev(BRANCH), null, "the branch is deleted after the rebase lands (#162's ordering)");
  });

  it("fast-forwards main onto its frozen tip with no merge commit", () => {
    assert.notEqual(head, tip, "the landing is the rewritten tip, not the staging tip's sha");
    assert.notEqual(head, mainBefore, "main moved past its old tip");
    assert.equal(h.rev(`${head}^`), mainBefore, "the landed commit's parent is main's frozen tip — a fast-forward, not a merge commit");
    const parents = h.git(["rev-list", "--parents", "-1", "main"]).stdout.trim().split(/\s+/);
    assert.equal(parents.length, 2, "no merge commit — a rebase landing keeps the history linear");
    const subj = h.git(["log", "-1", "--format=%s", "main"]).stdout.trim();
    assert.doesNotMatch(subj, /^Reconcile afk\/staging into main/, "no reconcile commit is created on the rebase path");
  });

  it("reports the mapping verbatim and never runs the reconcile fallback", () => {
    assert.match(ran.stderr, /rebased onto main's tip and landed by fast-forward/);
    assert.match(ran.stderr, new RegExp(`pre-rebase tip ${tip.slice(0, 12)} → landed ${head.slice(0, 12)}`), "the pre-rebase tip → landed tip mapping is reported verbatim");
    assert.doesNotMatch(ran.stderr, /gated non-ff reconcile merge/, "the reconcile fallback never ran");
  });

  it("leaves both sides' work in the landed tree and no worktree behind", () => {
    const tree = h.git(["ls-tree", "--name-only", "main"]).stdout;
    assert.match(tree, /f-\d/, "the staging side's file is in the landed tree");
    assert.match(tree, /moved\.txt/, "main's own move is in the landed tree");
    const wt = h.git(["worktree", "list"]).stdout;
    assert.equal(wt.trim().split("\n").length, 1, `only the main worktree remains: ${wt}`);
    const tmp = h.sh("ls -A tmp 2>/dev/null | wc -l");
    assert.equal(tmp.stdout.trim(), "0", "the rebase worktree is removed");
  });
});

test("#605 the reconcile fallback still lands a merge commit when the rebase is forced to fail — the gate runs on the merged tree only", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`], timeoutSecs: 5 };
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then echo "rebase: simulated lost race" >&2; exit 1; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, gate, failLine);
    assert.equal(result.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(result.via, "reconcile", "a rebase that does not apply cleanly falls back to the gated reconcile merge");
    assert.match(stderr, /falls back to the gated reconcile merge/);
    const head = h.rev("main");
    const parents = h.git(["rev-list", "--parents", "-1", "main"]).stdout.trim().split(/\s+/);
    assert.equal(parents.length, 3, "the fallback lands a true merge commit");
    const subj = h.git(["log", "-1", "--format=%s", "main"]).stdout.trim();
    assert.match(subj, /^Reconcile afk\/staging into main/, "the human reconcile's subject shape");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, "the rebase path never ran a gate — the whole-tree gate judged the merged tree only");
    assert.equal(marks[0], h.git(["rev-parse", "main^{tree}"]).stdout.trim(), "the tested tree is the merged tree");
  } finally {
    h.cleanup();
  }
});

test("#572 a refused gate keeps its whole captured log, names the reds on the refusal header, and preserves every domain's own TAP", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const early = "not ok 1 - the first failure assertion text";
    const domainTap = "not ok 3 - the assertion text that only the domain log carries";
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: [
        "sh",
        "-c",
        `mkdir -p .sandcastle/logs && echo "${domainTap}" > .sandcastle/logs/verify-local-X.host-0.log && echo "${early}"; for i in $(seq 2 61); do echo "ok $i - later test"; done; echo "# fail 61"; exit 1`,
      ],
      timeoutSecs: 20,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite");
    const named = stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+\.log)/);
    assert.ok(named, `the guide names the kept log: ${stderr}`);
    assert.match(
      stderr,
      /^==> The AFK run's sync refused on 1 red\.\n    red: "the first failure assertion text"$/m,
      `the refusal header names the red test from the whole capture, not just its tail: ${stderr}`,
    );
    const kept = readFileSync(join(h.dir, ".sandcastle", "logs", named[1]), "utf8");
    assert.ok(kept.includes(early), "the kept file carries the whole captured gate output, first failure included");
    assert.match(kept, /# fail 61/, "and its end");
    const domains = stderr.match(/\.sandcastle\/logs\/(gate-[A-Za-z0-9._-]+\.domains)\//);
    assert.ok(domains, `the guide names the kept domain-log directory: ${stderr}`);
    const tap = readFileSync(join(h.dir, ".sandcastle", "logs", domains[1], "verify-local-X.host-0.log"), "utf8");
    assert.equal(tap.trim(), domainTap, "the failing domain's own TAP survives the throwaway worktree's removal");
  } finally {
    h.cleanup();
  }
});
