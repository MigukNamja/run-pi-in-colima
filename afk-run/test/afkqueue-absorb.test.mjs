/**
 * the boundary's non-ff reconcile: a clean absorb lands and closes its ticket, a refusing absorb is absorbed once and then filed
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  runQ, greenGate, redGate,
} from "./afkqueue-helpers.mjs";

test("#267 boundary: a clean non-ff reconcile-merges at the boundary itself — no agent session spent, the ticket closes via the reconcile", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.equal(prompts.length, 1, "only the ticket session ran — the boundary landed the clean non-ff itself");
    assert.match(err, /rebased onto main's tip and landed by fast-forward/, "the boundary takes the gated rebase path");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the rebase landing still closes the ticket");
    assert.match(gh.closes[0].comment, /gated rebase/);
    assert.match(gh.closes[0].comment, /no agent session was spent/, "the rebase path also spends no agent session on the divergence");
    assert.match(gh.closes[0].comment, /pre-rebase tip `[0-9a-f]{7,12}` → landed `[0-9a-f]{7,12}`/, "the close comment carries the pre-rebase tip → landed tip mapping");
    assert.equal(h.rev(BRANCH), null, "the staging branch is deleted after the rebase lands");
    const subj = h.git(["log", "-1", "--format=%s", "main"]);
    assert.equal(subj, "#260: the ticket work", "the landing is the rewritten ticket commit itself — no reconcile commit is created");
    assert.equal(h.git(["rev-list", "--parents", "-1", "main"]).split(/\s+/).length, 2, "history stays linear — a fast-forward, never a merge commit");
    const files = h.git(["ls-tree", "--name-only", "main"]);
    assert.match(files, /f-1\.txt/, "the staging side's file landed");
    assert.match(files, /f-2\.txt/, "main's own move survived");
  } finally {
    h.cleanup();
  }
});

test("#260 absorb: a non-ff the boundary cannot reconcile (a true conflict) makes the NEXT session merge main into staging; that boundary closes the ticket via staging absorb", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(
      h,
      [
        () => {
          h.commitFixed(BRANCH, "#260: the ticket work", "staging\n");
          h.commitFixed("main", "main moved under the run", "main\n");
        },
        () => h.absorbResolved(),
      ],
      prompts,
    );
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 1, failed: 0 }, "the landing counts as absorbed, not landed");
    assert.match(out, /landed 0 · skipped 0 · absorbed 1 · failed 0 · stop: no unblocked, untried ticket/);
    assert.match(prompts[1], /absorb session/, "the second prompt is the absorb session");
    assert.match(prompts[1], /no ticket is assigned/);
    assert.match(err, /the gated reconcile found a conflict/);
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the absorbed boundary still closes the landed ticket");
    assert.match(gh.closes[0].comment, /landed via staging absorb/);
  } finally {
    h.cleanup();
  }
});

test("#260 absorb: one attempt — an absorb session that still refuses stops the invocation non-zero, commits safe on staging, the merge-blocked bug is filed", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const run = fakeRun(h, [
      () => {
        h.commitFixed(BRANCH, "#260: the ticket work", "staging\n");
        h.commitFixed("main", "main moved under the run", "main\n");
      },
      () => {},
    ]);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(non-ff\)/, "the absorb that still refuses stops the invocation once the queue drains");
    assert.match(out, /stranded 1 · bug #400 filed/, "the exit hook files the merge-blocked bug — never a silent strand");
    assert.match(err, /the gated reconcile found a conflict/);
    assert.equal(gh.creates.length, 1, "exactly one merge-blocked bug");
    assert.match(gh.creates[0].title, /AFK cannot merge afk\/staging to main — non-ff/);
    assert.ok(gh.creates[0].labels.includes("ready-for-agent"), "a conflict is agent-actionable");
    assert.match(gh.creates[0].body, /afk:merge-blocked tip=/);
    assert.match(gh.creates[0].body, /classified reason: non-ff/);
    assert.equal(gh.closes.length, 0, "nothing reached main → nothing is closed");
    assert.notEqual(h.rev(BRANCH), null, "the staging branch survives for the next invocation");
  } finally {
    h.cleanup();
  }
});

test("#267 repair: a suite-gate refusal gets two repair sessions, then stops non-zero and files the merge-blocked bug", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
      () => {},
      () => {},
    ], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: redGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.equal(prompts.length, 3, "the refusal is repaired by two extra sessions");
    assert.match(prompts[1], /repair session/);
    assert.match(prompts[1], /at most 2 repair attempts this invocation/);
    assert.match(out, /stop: sync refused \(suite\)/);
    assert.match(out, /stranded 1 · bug #400 filed/);
    assert.equal(gh.creates.length, 1);
    assert.ok(gh.creates[0].labels.includes("ready-for-human"), "two failed repairs hand the suite red to a human");
    assert.match(gh.creates[0].body, /classified reason: suite/);
    assert.match(gh.creates[0].body, /repair attempts failed: 2/, "the repair attempts are counted in the bug body");
    assert.ok(gh.edits.some((e) => e.addLabel === "ready-for-human"), "two genuine failures escalate — the threshold is two");
  } finally {
    h.cleanup();
  }
});
