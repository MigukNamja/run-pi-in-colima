import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeBlockedLabel } from "../../src/afksync.mjs";
import { BRANCH, makeAfksyncrunnerFixture, runSync, runSyncInChild, countOf, greenGate, syncedSuiteGate } from "./afksyncrunner-kit.mjs";
import { runSyncInChildWithGitShim } from "./afksyncrunner-kit2.mjs";

test("#570 a whole-tree gate that cannot run on this host refuses as capability — the tree is not at fault, so no session and no repair commit is bought", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", "printf '%s\\n' '   FAIL workflows — the step cannot run here: install actionlint: brew install actionlint' >&2; exit 1"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability", `the verifier's FAIL host-tool line names a toolchain gap, not a red tree:\n${stderr}`);
    assert.equal(mergeBlockedLabel(r.kind), "ready-for-human", "a host short a tool is a human's repair");
    assert.match(stderr, /install actionlint/, "the install line is relayed verbatim");
    assert.match(stderr, /not the tree/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.ok(h.rev(BRANCH), "the staging branch survives");
  } finally {
    h.cleanup();
  }
});

test("#570 an ordinary red gate stays kind suite — an install line quoted inside failure prose is not a host gap", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", "printf '%s\\n' 'not ok 4 - the workflow lint fixture' '#   see: install actionlint: brew install actionlint — then re-run' >&2; exit 1"],
      timeoutSecs: 5,
    };
    const { r } = await runSync(h, { suiteGate: gate });
    assert.equal(r.kind, "suite", "only the verifier's anchored FAIL line classifies as capability");
    assert.equal(mergeBlockedLabel(r.kind), "ready-for-agent");
  } finally {
    h.cleanup();
  }
});

test("#267 gated reconcile (hook failure): a failing pre-merge-commit hook aborts the merge — no MERGE_HEAD, the gate is never bypassed", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    h.sh("mkdir -p .githooks && printf '#!/bin/sh\necho gitleaks: simulated secret finding >&2\nexit 1\n' > .githooks/pre-merge-commit && chmod +x .githooks/pre-merge-commit");
    h.git(["config", "core.hooksPath", ".githooks"]);
    const failLine = `if [ "$1" = "rebase" ] && [ "$2" = "--onto" ]; then exit 1; fi`;
    const { result, stderr } = runSyncInChildWithGitShim(h, syncedSuiteGate, failLine);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "hook", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "the merge was aborted — main is untouched");
    assert.ok(h.rev(BRANCH), "the staging branch survives");
    const mid = h.git(["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    assert.notEqual(mid.status, 0, "the abort removed MERGE_HEAD");
    assert.match(stderr, /refused after it started/);
    assert.match(stderr, /gitleaks: simulated secret finding/, "the hook's own output reaches the guide");
    assert.match(stderr, /Never bypass the gate \(--no-verify\)/);
  } finally {
    h.cleanup();
  }
});

test("#263 RC-1 non-ff refusal (conflict cell, child process): the refusal reaches the parent's stderr exactly once (indented), never raw; the classification still works", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn("moved.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const { result, stderr } = runSyncInChild(h, `suiteGate: { gitVersion: "git version 2.39.5", bashVersion: "5.2.15", installArgv: [], testArgv: ["true"], timeoutSecs: 5 }`);
    assert.equal(result.outcome, "refused");
    assert.equal(result.kind, "non-ff", "the classification proves the merge-tree pre-check stayed captured");
    assert.equal(countOf(stderr, /merge-tree reported a conflict/g), 1, `the refusal once, whole stderr:\n${stderr}`);
    assert.match(stderr, /^ {4}merge-tree reported a conflict/m, "the one occurrence is the guide's indented relay");
    assert.doesNotMatch(stderr, /^merge-tree reported/m, "the raw child-stream dup at column 0 is the #263 leak — gone");
  } finally {
    h.cleanup();
  }
});

test("catch-reconcile: a rejected run's commits sync by the same path and the branch is NEVER deleted", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn();
    const { r, stderr } = await runSync(h, { deleteOnSuccess: false, base, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.deleted, false, "the catch path must never delete the branch — even on success");
    assert.equal(h.rev("main"), tip, "the commits landed on main");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives for inspection");
    assert.match(stderr, /staging branch KEPT/);
  } finally {
    h.cleanup();
  }
});

test("catch path over a moved main (rejected run, non-ff): the gated rebase lands and the branch is NEVER deleted", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const base = h.rev("main");
    const tip = h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { deleteOnSuccess: false, base, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase", "main moved during the run, so the landing went through the gated rebase");
    assert.equal(r.deleted, false, "the catch path must never delete the branch — even on a rebase landing");
    assert.notEqual(h.rev(BRANCH), tip, "the branch moved to the rebased tip");
    assert.equal(h.rev(`${h.rev(BRANCH)}^`), mainBefore, "the moved branch points at the rebased tip — built on main's frozen tip");
    assert.equal(h.rev("main"), h.rev(BRANCH), "main fast-forwarded to the rebased tip");
    assert.notEqual(h.rev("main"), mainBefore, "main moved past its old tip");
    assert.match(stderr, /rebased onto main's tip and landed by fast-forward/);
    assert.match(stderr, /staging branch KEPT \(catch path — inspect before deleting\)/);
  } finally {
    h.cleanup();
  }
});
