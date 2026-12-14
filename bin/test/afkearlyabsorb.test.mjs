import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { earlyAbsorbAction, earlyAbsorbSnapshot, settleEarlyAbsorb } from "../../afk-run/src/afkq/afkq-earlyabsorb.mjs";
import { STAGING_BRANCH } from "../../afk-run/src/afksync.mjs";

const sink = () => ({ text: "", write(s) { this.text += s; } });

function repo({ mainFile = "g.txt", mainBody = "main\n", moves = true, humanOnly = null }) {
  const dir = mkdtempSync(join(tmpdir(), "earlyabsorb-"));
  const git = (argv) => execFileSync("git", argv, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "t"]);
  git(["config", "commit.gpgsign", "false"]);
  mkdirSync(join(dir, ".github/scripts"), { recursive: true });
  writeFileSync(join(dir, ".github/scripts/human-only-paths.json"), JSON.stringify({ paths: humanOnly ? [{ path: humanOnly }] : [] }));
  writeFileSync(join(dir, "f.txt"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  git(["checkout", "-q", "-b", STAGING_BRANCH]);
  writeFileSync(join(dir, "f.txt"), "staging\n");
  git(["commit", "-q", "-am", "#1: staged"]);
  git(["checkout", "-q", "main"]);
  if (moves) {
    writeFileSync(join(dir, mainFile), mainBody);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "main moved"]);
  }
  return dir;
}

test("main did not move: no action, no output", () => {
  const dir = repo({ moves: false });
  const state = {};
  const errOut = sink();
  assert.equal(earlyAbsorbAction({ state, root: dir, errOut }), null);
  assert.equal(errOut.text, "");
  assert.equal(state.earlyAbsorbUsed, undefined);
});

test("a boundary that just refused leaves the move to the exit landing", () => {
  const dir = repo({});
  const errOut = sink();
  assert.equal(earlyAbsorbAction({ state: { consecutiveRefusals: 1 }, root: dir, errOut }), null);
  assert.equal(errOut.text, "");
});

test("main moved with a clean merge: names the move and runs one early absorb", () => {
  const dir = repo({});
  const state = {};
  const errOut = sink();
  const action = earlyAbsorbAction({ state, root: dir, errOut });
  assert.deepEqual(action, { mode: "absorb", pick: null, repairBug: null, early: true });
  assert.match(errOut.text, /main moved 1 commit since afk\/staging forked/);
  assert.equal(state.earlyAbsorbUsed, true);
  assert.equal(earlyAbsorbAction({ state, root: dir, errOut }), null, "at most one early absorb per run");
});

test("main moved with a conflict outside the human-only set: one early absorb", () => {
  const dir = repo({ mainFile: "f.txt", mainBody: "main\n", humanOnly: "other/" });
  const action = earlyAbsorbAction({ state: {}, root: dir, errOut: sink() });
  assert.equal(action?.early, true);
});

test("main moved with a conflict on a human-only path: no session, left for the exit ladder", () => {
  const dir = repo({ mainFile: "f.txt", mainBody: "main\n", humanOnly: "f.txt" });
  const errOut = sink();
  assert.equal(earlyAbsorbAction({ state: {}, root: dir, errOut }), null);
  assert.match(errOut.text, /early absorb skipped — the conflict touches human-only paths \(f\.txt\)/);
});

test("a failed early absorb is settled: counters restored and the queue continues", () => {
  const state = { consecutiveFailures: 0, consecutiveRefusals: 0, repairFailures: 0, lastRefusal: { kind: "non-ff" } };
  const summary = { failed: 0 };
  const snapshot = earlyAbsorbSnapshot(state, summary);
  state.consecutiveFailures = 1;
  state.consecutiveRefusals = 1;
  summary.failed = 1;
  const errOut = sink();
  const out = settleEarlyAbsorb({ outcome: { next: "stop", exitCode: 1 }, snapshot, state, summary, errOut });
  assert.deepEqual(out, { next: "continue" });
  assert.equal(summary.failed, 0);
  assert.equal(state.consecutiveFailures, 0);
  assert.match(errOut.text, /early absorb did not land \(non-ff\)/);
});

test("a landed early absorb passes through untouched", () => {
  const state = { consecutiveFailures: 0 };
  const summary = { failed: 0, absorbed: 1 };
  const outcome = { next: "continue" };
  assert.equal(settleEarlyAbsorb({ outcome, snapshot: earlyAbsorbSnapshot(state, summary), state, summary, errOut: sink() }), outcome);
});

test("a failed early absorb puts afk/staging back at its pre-absorb tip", () => {
  const dir = repo({});
  const git = (argv) => execFileSync("git", argv, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const before = git(["rev-parse", STAGING_BRANCH]);
  const state = {};
  const summary = { failed: 0 };
  const snapshot = earlyAbsorbSnapshot(state, summary, dir);
  git(["checkout", "-q", STAGING_BRANCH]);
  git(["merge", "-q", "--no-edit", "main"]);
  git(["checkout", "-q", "main"]);
  assert.notEqual(git(["rev-parse", STAGING_BRANCH]), before);
  summary.failed = 1;
  const errOut = sink();
  settleEarlyAbsorb({ outcome: { next: "continue" }, snapshot, state, summary, errOut });
  assert.equal(git(["rev-parse", STAGING_BRANCH]), before);
  assert.match(errOut.text, /afk\/staging is back at/);
});
