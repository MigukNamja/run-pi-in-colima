/**
 * Seam: pickNext's staged and parked blockers (#822) — a ticket gated green on
 * afk/staging satisfies its dependents' native blockers though it stays OPEN
 * until the end-of-run merge; a parked ticket never does, transitively.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, fakeGh, fakeRun, pickNext, runQ } from "./afkqueue-helpers.mjs";
import { revokeStaged, stageTicket, pickVerdict } from "../../src/afkpick.mjs";

const issues = [{ number: 1, title: "base" }, { number: 2, title: "child" }, { number: 3, title: "grandchild" }];
const tracker = () => fakeGh({
  issues,
  blocked: { 2: 1, 3: 1 },
  blockers: { 2: [{ number: 1, state: "open" }], 3: [{ number: 2, state: "open" }] },
});

test("#822: a dependent of a staged ticket is picked, and the staged ticket is not re-picked", async () => {
  const h = fixture();
  try {
    const pick = await pickNext(tracker(), { repoRoot: h.dir, staged: new Set([1]) });
    assert.equal(pick.issue.number, 2);
    assert.deepEqual(pick.relied, [1]);
  } finally {
    h.cleanup();
  }
});

test("#822: a dependent of a parked ticket is skipped, transitively, and reported", async () => {
  const h = fixture();
  try {
    const skipped = new Map();
    const pick = await pickNext(tracker(), { repoRoot: h.dir, tried: new Set([1]), parked: new Set([1]), skipped });
    assert.equal(pick.picked, false);
    assert.deepEqual([...skipped], [[2, 1], [3, 1]]);
  } finally {
    h.cleanup();
  }
});

test("#822: a parked blocker outranks a staged one", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 4, title: "both" }], blocked: { 4: 2 }, blockers: { 4: [{ number: 1, state: "open" }, { number: 2, state: "open" }] } });
    const pick = await pickNext(gh, { repoRoot: h.dir, staged: new Set([1]), parked: new Set([2]) });
    assert.equal(pick.picked, false);
  } finally {
    h.cleanup();
  }
});

test("#822: revoking a staged ticket reports the dependents already picked on it", () => {
  const state = { staged: new Set(), stagedReliance: new Map([[2, new Set([1])], [5, new Set([9])]]) };
  stageTicket(state, 1);
  let err = "";
  const dependents = revokeStaged(state, 1, "red", { write: (t) => (err += t) });
  assert.deepEqual(dependents, [2]);
  assert.equal(state.staged.has(1), false);
  assert.match(err, /#2 was picked on staged #1, which is now red/);
  assert.deepEqual(revokeStaged(state, 1, "red", { write: () => {} }), []);
});

test("#822: the loop reads parked refs from earlier nights at startup — their dependents are skipped, they are not re-picked", async () => {
  const h = fixture();
  try {
    h.git(["checkout", "-q", "-b", "side"]);
    h.git(["commit", "-q", "--allow-empty", "-m", "#1: parked work"]);
    const tip = h.git(["rev-parse", "HEAD"]).trim();
    h.git(["checkout", "-q", "-"]);
    h.git(["update-ref", "refs/heads/afk/parked/1", tip]);
    const gh = tracker();
    const { r, err } = await runQ(h, { gh, run: fakeRun(h, [], []) });
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(err, /#2 skipped — it depends on parked #1/);
    assert.match(err, /#3 skipped — it depends on parked #1/);
  } finally {
    h.cleanup();
  }
});

test("#1646: the blocker walk is bounded — a 1001-ticket open cycle stops at the bound instead of walking forever", async () => {
  const blockers = {};
  for (let n = 1; n <= 1001; n++) blockers[n] = [{ number: n === 1001 ? 1 : n + 1, state: "open" }];
  const gh = fakeGh({ blockers });
  const verdict = await pickVerdict(gh, 1, { blockedBy: 1, staged: new Set([424242]), parked: new Set() });
  assert.equal(verdict.pickable, false, "a blocker cycle leaves the ticket unmet, never pickable");
  assert.equal(verdict.parkedRoot, null, "no ticket in the cycle is parked, so the verdict names no parked root");
});

test("#1646: the bound is the fixed 1000 steps — a 1002-ticket open chain that would resolve pickable stops unmet at the bound", async () => {
  const blockers = {};
  for (let n = 1; n <= 1001; n++) blockers[n] = [{ number: n + 1, state: "open" }];
  blockers[1002] = [];
  const gh = fakeGh({ blockers });
  const verdict = await pickVerdict(gh, 1, { blockedBy: 1, staged: new Set([424242]), parked: new Set() });
  assert.equal(verdict.pickable, false, "the walk stops at 1000 steps, one ticket short of the chain's clean end");
  assert.equal(verdict.parkedRoot, null, "the bound is not a parked root, so the verdict names none");
});
