/**
 * whole-tree and shape-gate refusals route to one repair session, a human handoff, and the merge-blocked bug's label vocabulary
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import {
  coverageVerdictRefusal, mergeBlockedLabel, BRANCH, fixture,
  fakeGh, fakeRun, runQ, redGate, greenGate,
  redShapeGate,
} from "./afkqueue-helpers.mjs";

describe("#541 a red whole-tree gate on the fast-forward path strands the ticket the same way: two repair sessions, then the merge-blocked bug", () => {
  let h, gh, prompts, mainBefore, ran;
  before(async () => {
    h = fixture();
    gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    prompts = [];
    mainBefore = h.rev("main");
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work"), () => {}, () => {}], prompts);
    const outcome = await runQ(h, { gh, run, suiteGate: redGate });
    ran = outcome;
  });
  after(() => h?.cleanup());

  it("refuses and spends two repair sessions before stopping", () => {
    assert.equal(ran.r.exitCode, 1, ran.err);
    assert.deepEqual(ran.r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.equal(prompts.length, 3, "the refusal is repaired by two extra sessions");
    assert.match(prompts[1], /repair session/);
    assert.match(prompts[1], /at most 2 repair attempts this strand/);
    assert.match(prompts[1], /refusal kind: suite/, "#888: the suite refusal's own text is the repair task");
    assert.match(ran.out, /stop: sync refused \(suite\)/);
  });

  it("files one ready-for-human bug naming the suite red, and publishes nothing", () => {
    assert.match(ran.out, /stranded 1 · bug #400 filed/);
    assert.equal(gh.creates.length, 1);
    assert.ok(gh.creates[0].labels.includes("ready-for-human"), "two failed repair sessions spend the budget: the exit sweep hands the bug to a human");
    assert.match(gh.creates[0].body, /classified reason: suite/);
    assert.match(gh.creates[0].body, /repair attempts failed: 2/);
    assert.equal(h.rev("main"), mainBefore, "nothing published — the fast-forward never happened under a red gate");
    assert.notEqual(h.rev(BRANCH), null, "the staging branch survives for the next invocation");
  });
});

test("#525 a shape-gate refusal is agent-actionable: two repair sessions, then the sync refuses", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work"), () => {}, () => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run, shapeGate: redShapeGate });
    assert.equal(r.exitCode, 1, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(shape\)/);
    assert.match(out, /stranded 1 · bug #400 filed/);
    assert.equal(prompts.length, 3, "the refusal is repaired by two extra sessions, same budget as a suite red");
    assert.match(err, /CRITICAL src\/hotspot\.mjs:12/, "repowise's finding lines reach the run log");
    assert.match(prompts[1], /CRITICAL src\/hotspot\.mjs:12/, "#888: the finding reaches the repair session's own prompt");
    assert.match(prompts[1], /refusal kind: shape/);
    assert.doesNotMatch(prompts[1], /`git merge main`/, "#888: a shape refusal is not the merge-main recipe");
    assert.match(err, /commits are safe on staging/);
  } finally {
    h.cleanup();
  }
});

describe("#525 the shape-gate merge-blocked bug carries the fix-the-finding repair and, once two repairs fail, ready-for-human", () => {
  let h, gh, prompts, mainBefore, ran;
  before(async () => {
    h = fixture();
    mainBefore = h.rev("main");
    gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work"), () => {}, () => {}], prompts);
    const outcome = await runQ(h, { gh, run, shapeGate: redShapeGate });
    ran = outcome;
  });
  after(() => h?.cleanup());

  it("files one ready-for-human bug titled with the shape red", () => {
    assert.equal(gh.creates.length, 1);
    assert.equal(mergeBlockedLabel("shape"), "ready-for-agent");
    assert.ok(gh.creates[0].labels.includes("ready-for-human"), "two failed repair sessions on a shape red spend the budget: the exit sweep hands the bug to a human");
    assert.match(gh.creates[0].title, /— shape/);
    assert.match(gh.creates[0].body, /classified reason: shape/);
  });

  it("carries the fix-the-finding repair and the boundary's strict re-run command", () => {
    assert.match(gh.creates[0].body, /Fix the finding and commit to `afk\/staging`/, "the repair names the finding fix, never a bare re-run — re-running bin\/afk.sh would re-refuse");
    assert.match(gh.creates[0].body, /VERIFY_HEAD=afk\/staging bash \.github\/scripts\/verify-local\.sh --only health --strict/, "the re-run command is in the bug body for the next repair session — the strict form the boundary runs");
    assert.match(gh.creates[0].body, /CRITICAL src\/hotspot\.mjs:12/, "the captured gate output rides the bug body");
    assert.equal(gh.closes.length, 0, "nothing reached main → nothing is closed");
    assert.notEqual(h.rev(BRANCH), null, "the staging branch survives for the next invocation");
    assert.equal(h.rev("main"), mainBefore, "host HEAD unchanged");
  });
});

test("#525 the merge-blocked label vocabulary is unchanged for the existing kinds", () => {
  assert.equal(mergeBlockedLabel("non-ff"), "ready-for-agent");
  assert.equal(mergeBlockedLabel("suite"), "ready-for-agent");
  assert.equal(mergeBlockedLabel("hook"), "ready-for-agent");
  assert.equal(mergeBlockedLabel("merge"), "ready-for-human");
  assert.equal(mergeBlockedLabel("unknown"), "ready-for-human");
});

test("#674 an untraceable landing routes to a human, not a repair session — the night's waste becomes a one-command morning", () => {
  assert.equal(mergeBlockedLabel("untraceable"), "ready-for-human", "no repair session can clear a missing tracer, so the label is the human's");
  assert.equal(mergeBlockedLabel("coverage"), "ready-for-agent", "a coverage refusal stays the agent's: a test can execute the line");
  const ref = coverageVerdictRefusal({
    verdict: { kind: "untraceable", detail: "untraceable: .github/scripts/verify-local.sh", shellFiles: [".github/scripts/verify-local.sh"], unmeasuredFiles: [], repair: "a human lands it" },
    tail: "t",
  });
  assert.equal(ref.kind, "untraceable", "the scorer's kind survives the afksync wrapper — the label is decided from it");
  assert.match(ref.detail, /refuse \(untraceable\)/);
  const unmeasured = coverageVerdictRefusal({
    verdict: { kind: "unmeasured", detail: "unmeasured: x.mjs", shellFiles: [], unmeasuredFiles: ["x.mjs"], repair: "r" },
    tail: "t",
  });
  assert.equal(unmeasured.kind, "coverage", "unmeasured .mjs is still the agent's to fix");
});

test("#696 a defective capture at startup is host-only: no session is spent on a hole no commit can fill", async () => {
  const h = fixture();
  try {
    h.commitStaging("#260: the stranded work");
    const gh = fakeGh({ issues: [{ number: 260, title: "the work" }] });
    let ran = false;
    const { r, out } = await runQ(h, {
      gh,
      suiteGate: { ...greenGate, convertArgv: ["sh", "-c", "printf 'capture-defective: x\\n' >&2; exit 4"] },
      run: async () => {
        ran = true;
        return { iterations: [] };
      },
    });
    assert.equal(r.exitCode, 1);
    assert.equal(ran, false, "a capture defect is not session-repairable — spending a session on it burns the night");
    assert.match(out, /stop: sync refused \(capture\)/, out);
  } finally {
    h.cleanup();
  }
});
