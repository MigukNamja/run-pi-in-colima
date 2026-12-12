/**
 * Seam: umbrella parents settled when a child changes (#1001) — the upward walk closes an umbrella with its last child,
 * reopens it when a child comes back, and leaves unlinked, held and unlabelled tickets alone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { settleParentsOf, parentOf } from "../../src/afkq/afkq-parents.mjs";
import { fixture, fakeGh } from "./afkqueue-helpers.mjs";

const kid = (number, over = {}) => ({ number, title: `child ${number}`, body: "Part of #900\n", state: "CLOSED", stateReason: "COMPLETED", closedAt: "2026-05-01", ...over });
const ticket = (number, over = {}) => ({ number, title: `t${number}`, body: "plan", labels: ["umbrella"], ...over });

const member = (over = {}) => ticket(901, { body: "Part of #900\nwork", labels: [], ...over });

async function walk({ n = 901, issues, states = {}, setup = () => {}, keepThrow = false, ...ghOpts }) {
  const h = fixture();
  try {
    setup(h);
    const gh = fakeGh({ issues, states, ...ghOpts });
    let err = "";
    let thrown = "";
    try {
      await settleParentsOf({ gh, root: h.dir, n, errOut: { write: (t) => { err += t; } } });
    } catch (e) {
      thrown = String(e?.message ?? e);
      if (!keepThrow) throw e;
    }
    return { gh, err, thrown };
  } finally {
    h.cleanup();
  }
}

const base = (extra = {}) => ({ issues: [ticket(900), member()], states: { 901: "CLOSED" }, children: [kid(901)], setup: (h) => h.commitMain("#901: one"), ...extra });

test("#1001: closing the last child closes the umbrella with the evidence comment", async () => {
  const { gh } = await walk(base());
  assert.deepEqual(gh.closes.map((c) => c.number), [900]);
  assert.match(gh.closes[0].comment, /#901 closed 2026-05-01/);
});

test("#1001: an open sibling keeps the umbrella open", async () => {
  const { gh } = await walk(base({ children: [kid(901), kid(902, { state: "OPEN", stateReason: "" })] }));
  assert.deepEqual(gh.closes, []);
});

test("#1001: do-not-close and hold withhold the close and the reopen", async () => {
  for (const label of ["do-not-close", "hold"]) {
    const closing = await walk(base({ issues: [ticket(900, { labels: ["umbrella", label] }), member()] }));
    assert.deepEqual([closing.gh.closes, closing.gh.edits], [[], []], label);
    const reopening = await walk(base({ states: { 900: "CLOSED" }, issues: [ticket(900, { labels: ["umbrella", label] }), member()] }));
    assert.deepEqual(reopening.gh.reopens, [], label);
  }
});

test("#1001: unclear evidence hands the umbrella to ready-for-human", async () => {
  const { gh } = await walk(base({ setup: () => {} }));
  assert.deepEqual(gh.closes, []);
  assert.deepEqual(gh.edits.map((e) => [e.number, e.addLabel]), [[900, "ready-for-human"]]);
});

const handoffCalls = (gh) => gh.calls.filter((a) => a[0] === "issue" && (a[1] === "edit" || a[1] === "comment")).map((a) => a[1]);

test("#1899: the umbrella handoff relabels before it posts the note that says it is relabelled", async () => {
  const ok = await walk(base({ setup: () => {} }));
  assert.deepEqual(handoffCalls(ok.gh), ["edit", "comment"]);

  const failed = await walk(base({ setup: () => {}, keepThrow: true, failEdit: [900] }));
  assert.deepEqual(handoffCalls(failed.gh), ["edit"], "a failed relabel posts no note claiming one landed");
  assert.deepEqual(failed.gh.edits, [], "the failed relabel left no label on the umbrella");
  assert.match(failed.thrown, /simulated edit failure/);

  const noNote = await walk(base({ setup: () => {}, keepThrow: true, failComment: [900] }));
  assert.deepEqual(handoffCalls(noNote.gh), ["edit", "comment"], "the note is attempted once, never retried");
  assert.deepEqual(noNote.gh.edits.map((e) => [e.number, e.addLabel]), [[900, "ready-for-human"]], "a failed note leaves the relabel that did land");
  assert.match(noNote.thrown, /simulated comment failure/);
});

test("#1001: a reopened or added child reopens a closed umbrella with a comment naming it", async () => {
  const { gh } = await walk(base({ states: { 900: "CLOSED" }, children: [kid(901, { state: "OPEN", stateReason: "" })] }));
  assert.equal(gh.reopens.length, 1);
  assert.match(gh.reopens[0].comment, /#901/);
});

test("#1001: a ticket without the umbrella label is never closed or reopened by a child", async () => {
  const { gh } = await walk(base({ issues: [ticket(900, { labels: ["ready-for-agent"] }), member()] }));
  assert.deepEqual([gh.closes, gh.reopens, gh.edits], [[], [], []]);
});

test("#1001: a malformed or multi-parent first line is unlinked and logged", async () => {
  for (const body of ["Part of 900", "Part of #900 and #901x #902"]) {
    const { gh, err } = await walk(base({ issues: [ticket(900), ticket(901, { body, labels: [] })] }));
    assert.deepEqual(gh.closes, []);
    assert.match(err, /#901 treated as unlinked/);
  }
});

test("#1001: the sub-issue parent is the fallback, and a disagreeing Part-of line is unlinked", async () => {
  const sub = await walk(base({ issues: [ticket(900), ticket(901, { body: "no link", labels: [] })], parents: { 901: 900 } }));
  assert.deepEqual(sub.gh.closes.map((c) => c.number), [900]);
  const both = await walk(base({ parents: { 901: 777 } }));
  assert.deepEqual(both.gh.closes, []);
  assert.match(both.err, /unlinked/);
});

test("#1001: the walk climbs the chain, closing each umbrella up to MAX_DEPTH", async () => {
  const { gh } = await walk({
    issues: [ticket(800), ticket(900, { body: "Part of #800\nplan" }), member()],
    states: { 901: "CLOSED" },
    children: [kid(901), kid(900, { body: "Part of #800\n" })],
    setup: (h) => { h.commitMain("#901: one"); h.commitMain("#900: umbrella"); },
  });
  assert.deepEqual(gh.closes.map((c) => c.number), [900, 800]);
});

test("#1001: a second walk after the umbrella closed closes it once", async () => {
  const h = fixture();
  try {
    h.commitMain("#901: one");
    const gh = fakeGh({ issues: [ticket(900), member()], states: { 901: "CLOSED" }, children: [kid(901)] });
    for (let i = 0; i < 2; i++) await settleParentsOf({ gh, root: h.dir, n: 901, errOut: { write() {} } });
    assert.equal(gh.closes.length, 1);
  } finally {
    h.cleanup();
  }
});

test("#1001: parentOf reads the first line only", async () => {
  const gh = fakeGh({ issues: [ticket(901, { body: "intro\nPart of #900", labels: [] })] });
  assert.equal(await parentOf(gh, 901), null);
});
