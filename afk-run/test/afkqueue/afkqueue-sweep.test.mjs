/**
 * the sweeps: empty repair and absorb retries that land without a session, the exit sweep closing a landed strand, stranded startup and the stale staging branch
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  stagingStranded, BRANCH, fixture, fakeGh,
  fakeRun, runQ, greenGate,
} from "./afkqueue-helpers.mjs";

test("#300 empty repair: the landing is retried without a session and a drained queue still ends normally", async () => {
  const h = fixture();
  try {
    const orphan = "cd".repeat(20);
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${orphan} -->\nrefs: #300\nrepair attempts failed: 1`, labels: ["ready-for-agent"] }],
      blocked: { 500: 1 },
    });
    const prompts = [];
    const run = fakeRun(h, [() => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, "an empty repair re-runs the landing, finds nothing, and the drained queue ends the invocation");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(out, /stop: no unblocked, untried ticket/);
    assert.doesNotMatch(out, /skipped 1/);
    assert.match(prompts[0], /repair session/);
    assert.match(prompts[0], /bug #500/);
    assert.match(err, /the repair session produced no commits — the landing is retried without a session/);
    assert.equal(gh.comments.length, 0, "nothing is stranded — the open bug is not updated");
    assert.equal(gh.edits.length, 0);
    assert.equal(gh.closes.length, 0);
  } finally {
    h.cleanup();
  }
});

test("#300 empty absorb: the landing is retried without a session and the queue moves on to the next ticket", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = fakeGh({ issues: [{ number: 300, title: "the strand's ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.git(["branch", "-f", BRANCH, "main"]), () => h.commitStaging("#300: the ticket work")], prompts);
    const { r, out, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "an empty absorb is not a failure — the next ticket lands");
    assert.match(prompts[0], /absorb session/);
    assert.match(prompts[1], /Ticket #300/, "the queue picks the next ticket after the retried landing");
    assert.deepEqual(gh.closes.map((c) => c.number), [300]);
    assert.equal(gh.creates.length, 0, "nothing is stranded — no bug is filed");
    assert.doesNotMatch(out, /skipped 1/);
  } finally {
    h.cleanup();
  }
});

test("#267 sweep: a merge-blocked bug whose recorded tip has landed closes at the exit sweep, with the landing sha", async () => {
  const h = fixture();
  try {
    h.commitStaging("#300: last invocation's refused work");
    h.commitMain("main moved after the refusal");
    const tip = h.rev(BRANCH);
    const gh = fakeGh({
      issues: [{ number: 420, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${tip} -->\nrefs: #300\nrepair attempts failed: 1`, labels: ["ready-for-agent"] }],
    });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work")], prompts);
    const { r, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 2, skipped: 0, absorbed: 0, failed: 0 }, "the startup reconcile landing and the fresh ticket's landing");
    assert.equal(prompts.length, 1, "no repair session — the startup reconcile landed the strand itself");
    assert.deepEqual(gh.closes.map((c) => c.number), [300, 260, 420], "the strand's ticket closes at the startup landing, the fresh one at its boundary; the bug closes at the exit sweep");
    assert.match(gh.closes[2].comment, /rewritten tips are never ancestors/, "the rebase path rewrites the recorded tip — the sweep closes through the rebase repair cell");
    assert.match(gh.closes[2].comment, /The merge-blocked bug closes/);
    assert.match(gh.closes[2].comment, new RegExp(`Landed on main in ${h.rev("main").slice(0, 7)}`), "the sweep still names the landing sha from the ticket's history");
    assert.equal(gh.creates.length, 0, "nothing is stranded at the exit — no new bug");
  } finally {
    h.cleanup();
  }
});


test("#260 stranded startup: a strand the boundary cannot reconcile (a true conflict) absorbs BEFORE any pick; its ticket closes at that boundary", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#300: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = fakeGh({ issues: [{ number: 260, title: "fresh work" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => h.absorbResolved(),
      () => h.commitStaging("#260: the ticket work"),
    ], prompts);
    const { r, err } = await runQ(h, { gh, run, suiteGate: greenGate });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 1, failed: 0 });
    assert.match(err, /stranded .*the first session absorbs main into the staging branch \(merge or rebase\) before any pick/);
    assert.match(prompts[0], /absorb session/, "the first session is the absorb, before any pick");
    assert.deepEqual(gh.closes.map((c) => c.number), [300, 260], "the stranded ticket closes at the absorb boundary, the fresh one at its own");
  } finally {
    h.cleanup();
  }
});

test("#260 stale staging branch: an already-merged tip is best-effort deleted and the pick proceeds normally", () => {
  const h = fixture();
  try {
    h.commitStaging("#260: synced long ago");
    h.git(["merge", "--ff-only", BRANCH]);
    h.commitMain("main moved on past the synced tip");
    const before = stagingStranded(h.dir);
    assert.equal(before.stranded, false);
    assert.equal(before.stale, true);
    assert.equal(before.cleaned, true, "`branch -d` refuses unmerged branches, so the cleanup is safe");
    assert.equal(stagingStranded(h.dir).stale, false, "the second call sees no branch at all");
    assert.equal(stagingStranded(join(h.dir, "nope")).stranded, false, "a missing repo degrades to not-stranded");
  } finally {
    h.cleanup();
  }
});
