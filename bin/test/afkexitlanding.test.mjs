import { test } from "node:test";
import assert from "node:assert/strict";
import { exitLanding } from "../../afk-run/src/afkq/afkq-exitlanding.mjs";
import { endLanding } from "../../afk-run/src/afkq/afkq-exit.mjs";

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

test("every attempt banner names the attempt and truncates the main tip", async () => {
  const h = harness({ results: [nonFf, synced], tips: ["abcdef0123456789"] });
  await h.run();
  assert.equal((h.errOut.text.match(/against main /g) ?? []).length, 2);
  assert.match(h.errOut.text, /attempt 1 of 3 against main abcdef012345 — fast-forward, gated rebase, gated reconcile\./);
  assert.doesNotMatch(h.errOut.text, /abcdef0123456789/);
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

test("an end landing that crashes refuses the night instead of throwing out of the funnel", async () => {
  const state = {};
  const errOut = sink();
  await endLanding({
    syncArgs: { repoRoot: "/x", gateStaging: true },
    state,
    errOut,
    land: async () => { throw new Error("boom"); },
  });
  assert.match(errOut.text, /the end-of-run landing crashed \(boom\) — treating it as a refusal/);
  assert.equal(state.lastRefusal.kind, "unknown");
  assert.equal(state.lastRefusal.detail, "end landing crashed: boom");
  assert.equal(state.lastRefusal.watchdog, null);
});
