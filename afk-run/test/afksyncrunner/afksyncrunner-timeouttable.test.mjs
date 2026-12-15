import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, makeAfksyncrunnerFixture, runSync } from "./afksyncrunner-kit.mjs";
import { runSyncInChildWithGitShim } from "./afksyncrunner-kit2.mjs";

test("#558 the timeout table falls back honestly when the kill landed before the domains runner announced anything", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["sleep", "30"], timeoutSecs: 2 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite");
    assert.match(stderr, /the captured output carries no domains-runner lines — the kill landed before the domains runner announced any domain/);
    assert.doesNotMatch(stderr, /still running at the kill/);
  } finally {
    h.cleanup();
  }
});

test("#541 a whole-tree gate with no cached dependencies refuses fail-closed — a step that cannot run is not a pass", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    writeFileSync(join(h.dir, "package-lock.json"), "{}\n");
    h.git(["add", "package-lock.json"]);
    h.git(["commit", "-q", "-m", "lockfile"]);
    h.commitOn();
    const mainBefore = h.rev("main");
    const gate = { gitVersion: "git version 2.39.5", cacheDeps: true, testArgv: ["true"], timeoutSecs: 5 };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "suite", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    const exists = (p) => { try { readFileSync(p); return true; } catch { return false; } };
    assert.equal(exists(join(h.dir, ".sandcastle", "last-suite-pass.json")), false, "no pass recorded — an unrunnable step proves nothing");
    assert.match(stderr, /no cached dependencies for this lockfile/);
  } finally {
    h.cleanup();
  }
});

test("#605/#541 the non-ff boundary tests the rebased tree, and a fresh publishable head forces a rerun — a pass is never reused across tickets", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const mkGate = () => ({
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
      timeoutSecs: 5,
    });
    h.commitOn("t1.txt");
    const first = await runSync(h, { suiteGate: mkGate() });
    assert.equal(first.r.outcome, "synced", `stderr: ${first.stderr}`);
    assert.equal(first.r.via, "ff");
    const tip2 = h.commitOn("t2.txt");
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    const second = await runSync(h, { suiteGate: mkGate() });
    assert.equal(second.r.outcome, "synced", `stderr: ${second.stderr}`);
    assert.equal(second.r.via, "rebase", "main moved under the run — the boundary takes the gated rebase path");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 2, "the landing gate ran again — the recorded pass never covers a different ticket's tree");
    const rebasedTree = h.git(["rev-parse", "main^{tree}"]).stdout.trim();
    assert.equal(marks[1], rebasedTree, "the non-ff boundary tests the rebased tree — main's tree after the fast-forward is exactly that rebased tree");
    const tip2Tree = h.git(["rev-parse", `${tip2}^{tree}`]).stdout.trim();
    assert.notEqual(marks[1], tip2Tree, "the tested tree is the rebased tree, not the staging tip's");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(rec.tree, rebasedTree, "the record tracks the rebased tree after the rebase landing");
  } finally {
    h.cleanup();
  }
});

test("#541 a recorded pass is reused only while the tested tree and both tips are unchanged — a foreign merge failure never re-runs the gate", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
      timeoutSecs: 5,
    };
    const tip = h.commitOn();
    const failLine = `if [ "$1" = "merge" ] && [ "$2" = "--ff-only" ]; then echo "simulated foreign merge failure" >&2; exit 128; fi`;
    const first = runSyncInChildWithGitShim(h, gate, failLine);
    assert.equal(first.result.outcome, "refused");
    assert.equal(first.result.kind, "unknown", `stderr: ${first.stderr}`);
    assert.match(first.stderr, /testing the whole tree before landing/, "the gate ran before the failed merge");
    const afterFirst = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(afterFirst.length, 1, "the gate ran exactly once before the refusal");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-suite-pass.json"), "utf8"));
    assert.equal(rec.tip, tip, "the pass survived the refusal — the refusal was not the gate's");
    const second = await runSync(h, { suiteGate: gate });
    assert.equal(second.r.outcome, "synced", `stderr: ${second.stderr}`);
    assert.equal(second.r.via, "ff");
    assert.match(second.stderr, /reuses the recorded whole-tree pass/, "the retry reuses the pass — same tree, same tips");
    const afterSecond = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(afterSecond.length, 1, "the gate did not re-run for the identical publishable head");
  } finally {
    h.cleanup();
  }
});

test("#541 a nothing-to-sync boundary never runs the whole-tree gate — a red gate still lands an up-to-date branch", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.git(["branch", BRANCH, h.rev("main")]);
    const marksPath = join(h.dir, ".sandcastle", "gate-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["sh", "-c", `printf '%s\\n' "$(git rev-parse HEAD^{tree})" >> ${marksPath}`],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { suiteGate: gate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.commits, 0);
    assert.equal(r.deleted, true);
    const exists = (p) => { try { readFileSync(p); return true; } catch { return false; } };
    assert.equal(exists(marksPath), false, "zero commits → no gate, no worktree, no install");
    assert.doesNotMatch(stderr, /whole-tree gate/);
  } finally {
    h.cleanup();
  }
});
