/**
 * Seam: umbrella tickets at pick time (#876) — a ready-for-agent ticket with children is never a session: open children skip it with one log line,
 * all-done children close it with the evidence, and anything unclear hands it to a human or changes nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { settleUmbrella } from "../../src/afkq/afkq-umbrella.mjs";
import { fixture, fakeGh, fakeRun, runQ } from "./afkqueue-helpers.mjs";

const child = (number, over = {}) => ({ number, title: `child ${number}`, body: "Part of #900\n", state: "CLOSED", stateReason: "COMPLETED", closedAt: "2026-05-01", ...over });
const umbrella = (over = {}) => ({ number: 900, title: "umbrella", body: "the plan", ...over });
const handoffKinds = (gh) => gh.calls.filter((a) => a[0] === "issue" && (a[1] === "edit" || a[1] === "comment")).map((a) => a[1]);
const notes = (gh) => gh.comments.filter((c) => c.number === 900).length;

async function drive({ setup = () => {}, issues = [umbrella()], ...ghOpts }) {
  const h = fixture();
  try {
    setup(h);
    const gh = fakeGh({ issues, ...ghOpts });
    const prompts = [];
    const { r, err } = await runQ(h, { gh, run: fakeRun(h, [], prompts), maxTickets: 1 });
    return { r, err, gh, prompts };
  } finally {
    h.cleanup();
  }
}

test("#876: an umbrella with an open child is skipped, no session, one AFK queue line, label kept", async () => {
  const { r, err, gh, prompts } = await drive({ children: [child(901), child(902, { state: "OPEN", stateReason: "" })] });
  assert.equal(prompts.length, 0);
  assert.equal(r.summary.skipped, 1);
  assert.equal(err.split("\n").filter((l) => /umbrella #900 skipped — open children #902/.test(l)).length, 1);
  assert.deepEqual([gh.closes, gh.edits], [[], []]);
});

test("#876: every child closed as completed with commits on main closes the umbrella with the evidence and no session", async () => {
  const { err, gh, prompts } = await drive({ children: [child(901), child(902)], setup: (h) => { h.commitMain("#901: one"); h.commitMain("#902: two"); } });
  assert.equal(prompts.length, 0);
  assert.deepEqual(gh.closes.map((c) => c.number), [900]);
  assert.match(gh.closes[0].comment, /#901 closed 2026-05-01/);
  assert.match(gh.closes[0].comment, /#902 closed 2026-05-01/);
  assert.match(err, /umbrella #900 — every child done \(#901, #902\) — closed at pick/);
});

test("#876: sub-issues count as children and are unioned with Part-of children", async () => {
  const { gh } = await drive({ subIssues: { 900: [child(901)] }, children: [child(902)], setup: (h) => { h.commitMain("#901: one"); h.commitMain("#902: two"); } });
  assert.match(gh.closes[0].comment, /#901/);
  assert.match(gh.closes[0].comment, /#902/);
});

test("#876: a completed child without a commit is unsure — relabeled ready-for-human, not closed", async () => {
  const { gh, prompts } = await drive({ children: [child(901)] });
  assert.equal(prompts.length, 0);
  assert.deepEqual(gh.closes, []);
  assert.deepEqual(gh.edits.map((e) => [e.number, e.addLabel, e.removeLabel]), [[900, "ready-for-human", "ready-for-agent"]]);
});

test("#1001: a child closed as not planned or duplicate counts as done without a commit", async () => {
  const { gh } = await drive({ children: [child(901, { stateReason: "NOT_PLANNED" }), child(902, { stateReason: "DUPLICATE" }), child(903)], setup: (h) => h.commitMain("#903: three") });
  assert.deepEqual(gh.closes.map((c) => c.number), [900]);
  assert.match(gh.closes[0].comment, /#901 closed 2026-05-01 — closed as not planned/);
});

test("#1001: an umbrella-labelled ticket is never started and the pick closes it when every child is done", async () => {
  const { gh, prompts } = await drive({ issues: [umbrella({ labels: ["umbrella"] })], children: [child(901)], setup: (h) => h.commitMain("#901: one") });
  assert.equal(prompts.length, 0);
  assert.deepEqual(gh.closes.map((c) => c.number), [900]);
});

test("#1001: an umbrella-labelled ticket with open children is skipped, and one without children is still never started", async () => {
  const open = await drive({ issues: [umbrella({ labels: ["umbrella"] })], children: [child(901, { state: "OPEN", stateReason: "" })] });
  assert.equal(open.prompts.length, 0);
  assert.deepEqual(open.gh.closes, []);
  const bare = await drive({ issues: [umbrella({ labels: ["umbrella", "ready-for-agent"] })] });
  assert.equal(bare.prompts.length, 0);
});

test("#876: an unchecked box or a missing step marker is unsure", async () => {
  const a = await drive({ issues: [umbrella({ body: "- [x] a\n- [ ] b" })], children: [child(901)], setup: (h) => h.commitMain("#901: one") });
  assert.deepEqual(a.gh.closes, []);
  const b = await drive({ children: [child(901, { title: "a (step 1 of 2)" })], setup: (h) => h.commitMain("#901: one") });
  assert.deepEqual(b.gh.closes, []);
  assert.match(b.err, /step 2 of 2 not found/);
});

test("#876: do-not-close and hold withhold the umbrella close", async () => {
  for (const label of ["do-not-close", "hold"]) {
    const { gh } = await drive({ issues: [umbrella({ labels: ["ready-for-agent", label] })], children: [child(901)], setup: (h) => h.commitMain("#901: one") });
    assert.deepEqual([gh.closes, gh.edits], [[], []], label);
  }
});

test("#876: an unreadable tracker changes nothing and the umbrella is not started", async () => {
  for (const opts of [{ failSearch: true }, { failSubIssues: true }]) {
    const { err, gh, prompts } = await drive(opts);
    assert.equal(prompts.length, 0);
    assert.deepEqual([gh.closes, gh.edits], [[], []]);
    assert.match(err, /the settle stopped partway/);
  }
});

test("#876: a ticket with no children is picked as before, and a body that merely mentions a range is never a child source", async () => {
  const { prompts } = await drive({ issues: [umbrella({ body: "covers #901-#905" })] });
  assert.equal(prompts.length, 1);
});

test("#1901: the umbrella handoff relabels before the note that says it is relabelled", async () => {
  const ok = await drive({ children: [child(901)] });
  assert.deepEqual(handoffKinds(ok.gh), ["edit", "comment"]);

  const failed = await drive({ children: [child(901)], failEdit: [900] });
  assert.deepEqual(handoffKinds(failed.gh), ["edit"], "a failed relabel posts no note claiming one landed");
  assert.equal(notes(failed.gh), 0);
  assert.equal(failed.r.summary.skipped, 0, "nothing is counted as settled");
  assert.match(failed.err, /umbrella check for #900 failed/);

  const noNote = await drive({ children: [child(901)], failComment: [900] });
  assert.deepEqual(handoffKinds(noNote.gh), ["edit", "comment"], "the note is attempted once, never retried");
  assert.deepEqual(noNote.gh.edits.map((e) => [e.number, e.addLabel, e.removeLabel]), [[900, "ready-for-human", "ready-for-agent"]], "a failed note leaves the relabel that did land");
  assert.match(noNote.err, /umbrella check for #900 failed/);
  assert.doesNotMatch(noNote.err, /nothing changed/, "the relabel landed, so the failure must not claim nothing changed");
});

test("#1901: the umbrella handoff drops the umbrella label before the note that says to set it again", async () => {
  const ok = await drive({ issues: [umbrella({ labels: ["umbrella"] })], children: [child(901)] });
  assert.deepEqual(handoffKinds(ok.gh), ["edit", "edit", "comment"], "the note is the last of the three");
  assert.deepEqual(ok.gh.edits.map((e) => [e.addLabel, e.removeLabel]), [["ready-for-human", "ready-for-agent"], [null, "umbrella"]]);

  const noNote = await drive({ issues: [umbrella({ labels: ["umbrella"] })], children: [child(901)], failComment: [900] });
  assert.deepEqual(noNote.gh.edits.map((e) => [e.addLabel, e.removeLabel]), [["ready-for-human", "ready-for-agent"], [null, "umbrella"]], "both label changes land before the note is attempted");
  assert.equal(notes(noNote.gh), 0);
});

test("#876: the umbrella verdict is settled once per ticket per invocation", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [umbrella()], children: [child(902, { state: "OPEN", stateReason: "" })] });
    const state = {};
    const summary = { skipped: 0 };
    const errOut = { write() {} };
    for (let i = 0; i < 2; i++) assert.equal(await settleUmbrella({ gh, root: h.dir, state, summary, errOut, issue: umbrella() }), "skip");
    assert.equal(summary.skipped, 1);
  } finally {
    h.cleanup();
  }
});
