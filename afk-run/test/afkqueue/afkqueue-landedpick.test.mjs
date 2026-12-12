/**
 * Seam: a ready-for-agent ticket whose #<n>: commits are already on main is settled at pick time (#873) — closed with the shas, or handed to a human when the evidence is ambiguous, and never started as a session.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, fakeGh, fakeRun, runQ } from "./afkqueue-helpers.mjs";
import { settleLandedTicket } from "../../src/afkq/afkq-closeticket.mjs";

async function drive(setup, ghOpts) {
  const h = fixture();
  try {
    setup(h);
    const gh = fakeGh({ issues: [{ number: 900, title: "landed" }], ...ghOpts });
    const prompts = [];
    const { r, err } = await runQ(h, { gh, run: fakeRun(h, [], prompts), maxTickets: 1 });
    return { r, err, gh, prompts, sha: h.rev("main").slice(0, 7) };
  } finally {
    h.cleanup();
  }
}

test("#873: an open ready-for-agent ticket landed on main is closed with the shas and no session starts", async () => {
  const { r, err, gh, prompts, sha } = await drive((h) => h.commitMain("#900: done"));
  assert.equal(prompts.length, 0);
  assert.deepEqual(gh.closes.map((c) => c.number), [900]);
  assert.ok(gh.closes[0].comment.includes(sha), "the close comment names the main sha");
  assert.match(err, new RegExp(`AFK queue: #900 already landed on main \\(${sha}\\) — closed at pick`));
  assert.equal(r.summary.skipped, 1);
});

test("#873: do-not-close and hold labels leave a landed ticket open and untouched", async () => {
  for (const label of ["do-not-close", "hold"]) {
    const { gh, prompts } = await drive((h) => h.commitMain("#900: done"), { issues: [{ number: 900, title: "landed", labels: ["ready-for-agent", label] }] });
    assert.equal(prompts.length, 0);
    assert.deepEqual([gh.closes, gh.edits], [[], []], label);
  }
});

const atPick = (gh) => gh.closes.filter((c) => /before this run's pick/.test(c.comment));

function relabelled(gh, sha) {
  assert.deepEqual(atPick(gh), []);
  assert.deepEqual(gh.edits.map((e) => [e.number, e.addLabel, e.removeLabel]), [[900, "ready-for-human", "ready-for-agent"]]);
  assert.ok(gh.comments.at(-1).body.includes(sha), "the handoff names the commits");
}

test("#873: more commits for the ticket only on afk/staging is ambiguous — relabeled ready-for-human", async () => {
  const h = fixture();
  try {
    h.commitMain("#900: first");
    h.commitStaging("#900: second");
    h.git(["checkout", "-q", "main"]);
    const gh = fakeGh({ issues: [{ number: 900, title: "landed" }] });
    const summary = { skipped: 0 };
    let err = "";
    await settleLandedTicket({ gh, root: h.dir, state: {}, summary, errOut: { write: (t) => { err += t; } }, n: 900 });
    relabelled(gh, h.rev("main").slice(0, 7));
    assert.match(err, /relabeled ready-for-human, not closed/);
    assert.match(gh.comments.at(-1).body, /more #900: commits sit on afk\/staging/);
    assert.equal(summary.skipped, 1);
  } finally {
    h.cleanup();
  }
});

test("#873: an agent note recording review: unavailable or a blocked status is ambiguous", async () => {
  const notes = ["review: unavailable — skill errored", "Why: stuck\nNext steps:\n1. look"];
  for (const body of notes) {
    const { gh, sha } = await drive((h) => h.commitMain("#900: done"), { comments: [{ number: 900, body }] });
    relabelled(gh, sha);
  }
});

test("#830: a later review line supersedes an earlier review: unavailable note", async () => {
  const comments = [
    { number: 900, body: "review: unavailable — trivial follow-up" },
    { number: 900, body: "review: 3 findings, fixed 0" },
  ];
  const { gh } = await drive((h) => h.commitMain("#900: done"), { comments });
  assert.deepEqual(gh.closes.map((c) => c.number), [900]);
  assert.equal(gh.edits.length, 0);
  const last = await drive((h) => h.commitMain("#900: done"), { comments: comments.slice().reverse() });
  assert.equal(last.gh.closes.length, 0);
});

test("#873: a revert of the ticket's commit on main is ambiguous", async () => {
  const { gh } = await drive((h) => {
    h.commitMain("#900: done");
    h.commitMain('Revert "#900: done"');
  });
  assert.deepEqual(atPick(gh), []);
  assert.equal(gh.edits.length, 1);
  assert.match(gh.comments.at(-1).body, /a commit reverting it is on main/);
  assert.match(gh.comments.at(-1).body, /`[0-9a-f]{7}` #900: done/);
});

test("#873: a failed close or view never aborts the pick and is attempted once", async () => {
  const closeFail = await drive((h) => h.commitMain("#900: done"), { failClose: [900] });
  assert.equal(closeFail.r.exitCode, 0);
  assert.match(closeFail.err, /settling landed #900 failed/);
  assert.equal(closeFail.gh.closes.length, 1);
  const viewFail = await drive((h) => h.commitMain("#900: done"), { failView: [900] });
  assert.equal(viewFail.gh.closes.length, 0);
  assert.match(viewFail.err, /settling landed #900 failed/);
});

const settledKinds = (gh) => gh.calls.filter((a) => a[0] === "issue" && (a[1] === "edit" || a[1] === "comment")).map((a) => a[1]);

test("#1897: the handoff relabels before it posts the note that says the ticket is relabelled", async () => {
  const note = "stuck.\n\nWhy: the credential is gone.\n\nNext steps:\n1. ask a human\n";
  const ok = await drive((h) => h.commitMain("#900: done"), { comments: [{ number: 900, body: note }] });
  assert.deepEqual(settledKinds(ok.gh), ["edit", "comment"]);

  const failed = await drive((h) => h.commitMain("#900: done"), { comments: [{ number: 900, body: note }], failEdit: [900] });
  assert.deepEqual(settledKinds(failed.gh), ["edit"], "a failed relabel posts no note claiming one landed");
  assert.match(failed.err, /settling landed #900 failed/);
  assert.equal(failed.r.summary.skipped, 0, "nothing is counted as settled");

  const noNote = await drive((h) => h.commitMain("#900: done"), { comments: [{ number: 900, body: note }], failComment: [900] });
  assert.deepEqual(settledKinds(noNote.gh), ["edit", "comment"], "the note is attempted once, never retried");
  assert.deepEqual(noNote.gh.edits.map((e) => [e.number, e.addLabel, e.removeLabel]), [[900, "ready-for-human", "ready-for-agent"]], "a failed note leaves the relabel that did land");
  assert.match(noNote.err, /settling landed #900 failed/);
});

test("#873: a body line that merely starts with the ticket number is not landed evidence", async () => {
  const h = fixture();
  try {
    h.commitMain("unrelated work\n\n#900: mentioned in a body");
    const gh = fakeGh({ issues: [{ number: 900, title: "x" }] });
    await settleLandedTicket({ gh, root: h.dir, state: {}, summary: { skipped: 0 }, errOut: { write() {} }, n: 900 });
    assert.deepEqual([gh.closes, gh.edits], [[], []]);
  } finally {
    h.cleanup();
  }
});
