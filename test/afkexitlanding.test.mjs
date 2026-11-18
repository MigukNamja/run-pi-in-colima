import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exitLanding, humanOnlyConflict } from "../afk-run/src/afkq-exitlanding.mjs";
import { STAGING_BRANCH } from "../afk-run/src/afksync.mjs";

const sink = () => ({ text: "", write(s) { this.text += s; } });
const nonFf = { outcome: "refused", kind: "non-ff", detail: "conflict" };
const synced = { outcome: "synced", commits: 3 };

function harness({ results, tips = ["a"], guard = () => null, absorb }) {
  const calls = { land: 0, absorb: 0 };
  const state = {};
  const errOut = sink();
  let tipIdx = 0;
  const run = () =>
    exitLanding({
      syncArgs: { repoRoot: "/x" },
      state,
      errOut,
      land: async () => results[Math.min(calls.land++, results.length - 1)],
      tipOf: () => tips[Math.min(tipIdx++, tips.length - 1)],
      conflictGuard: guard,
      runAbsorb: absorb ?? (async () => { calls.absorb++; }),
    });
  return { run, calls, state, errOut };
}

test("a clean landing needs no absorb session", async () => {
  const h = harness({ results: [synced] });
  assert.equal((await h.run()).outcome, "synced");
  assert.equal(h.calls.absorb, 0);
});

test("a conflict at exit runs one absorb session, then lands", async () => {
  const h = harness({ results: [nonFf, synced] });
  assert.equal((await h.run()).outcome, "synced");
  assert.equal(h.calls.absorb, 1);
});

test("a conflict that survives the absorb strands with every rung named", async () => {
  const h = harness({ results: [nonFf] });
  const res = await h.run();
  assert.equal(res.outcome, "refused");
  assert.equal(h.calls.absorb, 1);
  assert.match(h.state.lastRefusal.detail, /absorb session 1 ran/);
  assert.match(h.state.lastRefusal.detail, /absorb session exhausted/);
  assert.match(h.state.lastRefusal.detail, /main tips seen/);
});

test("main moving during the gate retries with the new tip without an absorb session", async () => {
  const h = harness({ results: [nonFf, synced], tips: ["a", "b"] });
  assert.equal((await h.run()).outcome, "synced");
  assert.equal(h.calls.absorb, 0);
  assert.equal(h.calls.land, 2);
});

test("main moving again during the absorb refuses and does not loop", async () => {
  const h = harness({ results: [nonFf], tips: ["a", "a", "b", "c", "d", "e", "f"] });
  await h.run();
  assert.equal(h.calls.absorb, 1);
  assert.ok(h.calls.land <= 3);
  assert.equal(h.state.lastRefusal.kind, "non-ff");
});

test("a human-only conflict strands with no session", async () => {
  const h = harness({ results: [nonFf], guard: () => "the conflict touches human-only paths (x)" });
  await h.run();
  assert.equal(h.calls.absorb, 0);
  assert.match(h.state.lastRefusal.detail, /human-only/);
});

test("a non non-ff refusal is not routed to an absorb session", async () => {
  const h = harness({ results: [{ outcome: "refused", kind: "untraceable", detail: "shell" }] });
  await h.run();
  assert.equal(h.calls.absorb, 0);
  assert.equal(h.state.lastRefusal.kind, "untraceable");
});

test("a failing absorb session strands with the reason", async () => {
  const h = harness({ results: [nonFf], absorb: async () => { throw new Error("boom"); } });
  await h.run();
  assert.match(h.state.lastRefusal.detail, /absorb session 1 failed: boom/);
});

test("a spent wall-clock budget strands before another attempt", async () => {
  let t = 0;
  const calls = { land: 0 };
  const state = {};
  const out = await exitLanding({
    syncArgs: { repoRoot: "/x" },
    state,
    errOut: sink(),
    budgetMs: 10,
    now: () => (t += 20),
    land: async () => { calls.land++; return nonFf; },
    tipOf: () => `t${calls.land}`,
    conflictGuard: () => null,
    runAbsorb: async () => {},
  });
  assert.equal(out.outcome, "refused");
  assert.equal(calls.land, 1);
  assert.match(state.lastRefusal.detail, /wall-clock budget/);
});

function repoWithConflict({ declared }) {
  const dir = mkdtempSync(join(tmpdir(), "exitlanding-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, ".github/scripts"), { recursive: true });
  if (declared !== null) writeFileSync(join(dir, ".github/scripts/human-only-paths.json"), declared);
  writeFileSync(join(dir, "f.txt"), "base\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", STAGING_BRANCH);
  writeFileSync(join(dir, "f.txt"), "staging\n");
  git("commit", "-q", "-am", "staging");
  git("checkout", "-q", "main");
  writeFileSync(join(dir, "f.txt"), "main\n");
  git("commit", "-q", "-am", "main");
  return { dir, git };
}

test("a conflict on a declared human-only path is named", () => {
  const { dir } = repoWithConflict({ declared: JSON.stringify({ paths: [{ path: "f.txt" }] }) });
  assert.match(humanOnlyConflict(dir), /human-only paths \(f\.txt\)/);
});

test("a conflict outside the declared set is not human-only", () => {
  const { dir } = repoWithConflict({ declared: JSON.stringify({ paths: [{ path: "other/" }] }) });
  assert.equal(humanOnlyConflict(dir), null);
});

test("an unreadable declared set fails closed", () => {
  const { dir } = repoWithConflict({ declared: null });
  assert.match(humanOnlyConflict(dir), /unreadable \(fail closed\)/);
});

test("conflicted paths that cannot be computed fail closed", () => {
  const { dir, git } = repoWithConflict({ declared: JSON.stringify({ paths: [] }) });
  git("branch", "-D", STAGING_BRANCH);
  assert.match(humanOnlyConflict(dir), /cannot be computed \(fail closed\)/);
});

test("the default tip reader names the host HEAD", async () => {
  const { dir, git } = repoWithConflict({ declared: "{}" });
  const tip = git("rev-parse", "HEAD").trim();
  const state = {};
  await exitLanding({ syncArgs: { repoRoot: dir }, state, errOut: sink(), land: async () => ({ outcome: "refused", kind: "untraceable", detail: "x" }) });
  assert.match(state.lastRefusal.detail, new RegExp(tip));
  const bare = mkdtempSync(join(tmpdir(), "exitlanding-bare-"));
  await exitLanding({ syncArgs: { repoRoot: bare }, state, errOut: sink(), land: async () => ({ outcome: "refused", kind: "untraceable" }) });
  assert.match(state.lastRefusal.detail, /unknown/);
});
