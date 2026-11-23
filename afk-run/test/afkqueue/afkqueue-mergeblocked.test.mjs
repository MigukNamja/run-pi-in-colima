/**
 * merge-blocked dedupe and escalation: the strand's own bug, the no-bug report, the once-guard and the sweep's threshold
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  runQ, greenGate,
} from "./afkqueue-helpers.mjs";

test("#300 escalation: a second genuine failure — the absorb that still refuses — crosses the threshold and relabels ready-for-human with the runbook", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const tip = h.rev(BRANCH);
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\\nrefs: #300\\nrepair attempts failed: 1`, labels: ["ready-for-agent"] }],
    });
    const prompts = [];
    const run = fakeRun(h, [() => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.match(out, /stop: sync refused \(non-ff\)/);
    assert.match(err, /two consecutive failed repair attempts on the merge-blocked bug \(#420\)/);
    const relabel = gh.edits.find((e) => e.number === 420 && e.addLabel === "ready-for-human");
    assert.ok(relabel, "the second genuine failure relabels the bug");
    assert.equal(relabel.removeLabel, "ready-for-agent");
    assert.ok(gh.comments.some((c) => c.number === 420 && /Two consecutive repair attempts have failed/.test(c.body)), "the runbook is posted at the threshold");
    const section = gh.edits.find((e) => e.number === 420 && e.body);
    assert.match(section.body, /repair attempts failed: 2/);
  } finally {
    h.cleanup();
  }
});

test("#418 merge-blocked dedupe: the strand's own bug is updated, not whichever open bug is lowest-numbered", async () => {
  const h = fixture();
  try {
    const tip = h.commitFixed(BRANCH, "stranded work from an earlier refusal", "staging\\n");
    h.commitFixed("main", "main moved under it", "main\\n");
    const orphan = "ab".repeat(20);
    const gh = fakeGh({
      issues: [
        { number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrepair attempts failed: 0`, labels: ["ready-for-agent"] },
        { number: 500, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\nrepair attempts failed: 0`, labels: ["ready-for-agent"] },
      ],
    });
    const prompts = [];
    const run = fakeRun(h, [() => {}], prompts);
    const { r, out } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.ok(gh.comments.some((c) => c.number === 500 && /The strand persists/.test(c.body)), "the strand reports on the bug that records its tip");
    assert.ok(!gh.comments.some((c) => c.number === 420), "the unrelated lower-numbered bug is left alone");
    assert.ok(gh.edits.some((e) => e.number === 500 && e.body && e.body.includes(tip)), "the strand's tip lands in the right bug's body");
    assert.ok(!gh.edits.some((e) => e.number === 420));
    assert.match(out, /bug #500 updated/);
  } finally {
    h.cleanup();
  }
});

test("#418 merge-blocked dedupe: a strand no open bug records still reports on the one open bug — never a second bug", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const orphan = "ab".repeat(20);
    const gh = fakeGh({
      issues: [
        { number: 260, title: "the fresh ticket" },
        { number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrefs: #300\nrepair attempts failed: 1`, labels: ["ready-for-agent"] },
      ],
    });
    const prompts = [];
    const gate = { gitVersion: "git version 2.39.5", installArgv: [], testArgv: ["true"], timeoutSecs: 5 };
    const run = fakeRun(h, [
      () => {
        h.absorbResolved();
        gate.gitVersion = "git version 2.30.0";
      },
      () => {
        h.commitStaging("#260: the ticket work");
        h.commitMain("main moved under the run");
      },
    ], prompts);
    const { r, out } = await runQ(h, { gh, run, suiteGate: gate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 1, failed: 1 });
    assert.equal(gh.creates.length, 0, "an open merge-blocked bug absorbs the report — no second bug is filed");
    assert.ok(gh.comments.some((c) => c.number === 420 && /The strand persists/.test(c.body)), "the new strand is still reported on the open bug");
    assert.match(out, /bug #420 updated/);
  } finally {
    h.cleanup();
  }
});

test("#418 escalation once-guard: an already-ready-for-human bug at the threshold is updated without re-posting the runbook", async () => {
  const h = fixture();
  try {
    const tip = h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\\n");
    h.commitFixed("main", "main moved after the refusal", "main\\n");
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\nrefs: #300\nrepair attempts failed: 2`, labels: ["ready-for-human"] }],
    });
    const run = fakeRun(h, [() => {}]);
    const { r, out } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 1);
    assert.ok(!gh.edits.some((e) => e.addLabel), "no relabel — the bug is already ready-for-human");
    assert.ok(!gh.comments.some((c) => /Two consecutive repair attempts have failed/.test(c.body)), "the runbook is not re-posted on every later failure");
    assert.ok(gh.comments.some((c) => c.number === 420 && /The strand persists/.test(c.body)), "the refusal is still reported");
    const section = gh.edits.find((e) => e.number === 420 && e.body);
    assert.match(section.body, /repair attempts failed: 3/);
    assert.match(out, /bug #420 updated/);
  } finally {
    h.cleanup();
  }
});

test("#418 escalation in the sweep: the threshold is crossed at startup before any session, and the exit sweep does not re-post", async () => {
  const h = fixture();
  try {
    const tip = h.commitFixed(BRANCH, "stranded work from an earlier refusal", "staging\\n");
    h.commitFixed("main", "main moved under it", "main\\n");
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\nrepair attempts failed: 2`, labels: ["ready-for-agent"] }],
      blocked: { 420: 1 },
    });
    const prompts = [];
    const run = fakeRun(h, [() => h.absorbResolved()], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 1, failed: 0 });
    assert.equal(prompts.length, 1, "no repair session — the relabel made the bug ready-for-human before the drained-queue guard looked");
    const relabel = gh.edits.find((e) => e.number === 420 && e.addLabel === "ready-for-human");
    assert.ok(relabel, "the startup sweep relabels the bug at the threshold");
    assert.equal(relabel.removeLabel, "ready-for-agent");
    assert.equal(gh.comments.filter((c) => /Two consecutive repair attempts have failed/.test(c.body)).length, 1, "the runbook posts exactly once");
    assert.match(err, /two consecutive failed repair attempts on the merge-blocked bug \(#420\)/);
    assert.deepEqual(gh.closes.map((c) => c.number), [420], "the strand landed via the absorb; the exit sweep closes the bug");
    assert.match(gh.closes[0].comment, /recorded stranded tip/);
  } finally {
    h.cleanup();
  }
});
