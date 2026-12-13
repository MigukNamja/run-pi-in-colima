/**
 * Seam: afk-run/src/afkqueue.mjs — the queue loop that turns ready tickets
 * into landed sessions and closed issues, one invocation at a time.
 *
 * The suite is a family: this entry carries the pick/queue core, and the
 * afkqueue-*.test.mjs siblings each own one concern (boundary absorb, strand
 * escalation, budgets, prompts, outbox, retries, baseline, probe, landing
 * candidate) over the shared kit in afkqueue-helpers.mjs.
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import {
  pickNext, BRANCH, fixture, fakeGh,
  fakeRun, runQ,
} from "./afkqueue/afkqueue-helpers.mjs";

test("#260 pick: lowest-numbered open ready-for-agent issue wins; blocked and tried tickets are skipped; an empty queue drains", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 261, title: "b" }, { number: 260, title: "a" }, { number: 262, title: "c" }], blocked: { 261: 2 } });
    const first = await pickNext(gh, { repoRoot: h.dir });
    assert.equal(first.picked, true);
    assert.equal(first.issue.number, 260, "lowest number with no open blocker");
    const second = await pickNext(gh, { repoRoot: h.dir, tried: new Set([260]) });
    assert.equal(second.picked, true);
    assert.equal(second.issue.number, 262, "the tried ticket is not re-picked");
    const third = await pickNext(gh, { repoRoot: h.dir, tried: new Set([260, 262]) });
    assert.equal(third.picked, false);
    assert.equal(third.reason, "no unblocked, untried ticket", "all remaining tickets blocked/tried → a distinguishable end");
    const drained = await pickNext(fakeGh({ issues: [] }));
    assert.equal(drained.picked, false);
    assert.equal(drained.reason, "queue drained");
  } finally {
    h.cleanup();
  }
});

test("#260 pick: an issue whose `#N:` subject already reached main is never re-picked (the straggler check's job)", async () => {
  const h = fixture();
  try {
    h.commitMain("#7: already landed work");
    const gh = fakeGh({ issues: [{ number: 7, title: "landed earlier" }, { number: 8, title: "fresh" }] });
    const pick = await pickNext(gh, { repoRoot: h.dir });
    assert.equal(pick.picked, true);
    assert.equal(pick.issue.number, 8, "the landed issue is excluded by its commit subject");
    assert.ok(!gh.calls.some((c) => c[1] === "view" && c[2] === "7"), "no lookups for the landed issue");
  } finally {
    h.cleanup();
  }
});


describe("#260 queue: a landed session closes its issue with the merge sha and drains; the summary line pins the vocabulary", () => {
  let h, gh, prompts, ran;
  before(async () => {
    h = fixture();
    gh = fakeGh({ issues: [{ number: 260, title: "make close imply merged", body: "the body" }] });
    prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the ticket work")], prompts);
    ran = await runQ(h, { gh, run });
  });
  after(() => h?.cleanup());

  it("drains the queue and fast-forwards main", () => {
    assert.equal(ran.r.exitCode, 0, ran.err);
    assert.deepEqual(ran.r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.equal(ran.r.stopReason, "no unblocked, untried ticket", "the second pick sees only the tried ticket");
    assert.equal(h.rev("main"), h.rev("HEAD"), "main fast-forwarded");
    assert.equal(h.rev(BRANCH), null, "the landed boundary deletes the staging branch");
  });

  it("pins the vocabulary on the summary line", () => {
    assert.match(ran.out, /AFK queue summary — landed 1 · skipped 0 · absorbed 0 · failed 0 · stop: no unblocked, untried ticket\n$/);
    const mainSha = h.rev("main");
    assert.match(ran.out, new RegExp(`AFK✔ #260 closed on merge \\(${mainSha.slice(0, 7)}\\)`));
  });

  it("closes the landed issue with the merge evidence", () => {
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the launcher closed exactly the landed issue");
    const comment = gh.closes[0].comment;
    const mainSha = h.rev("main");
    assert.match(comment, new RegExp(`Landed on main in ${mainSha}`), "the comment carries the merge evidence");
    assert.match(comment, /#260: the ticket work/, "and the synced commit subjects");
    assert.match(comment, /the run itself never closes tickets/);
    assert.ok(!gh.calls.some((c) => c[0] === "issue" && c[1] === "close" && c[2] !== "260"));
  });
});


test("#260 skip invariant: a session that lands nothing skips — no sync, no close, the ticket stays open, the loop moves on", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 300, title: "needs a human decision", body: "unlandable" }] });
    const prompts = [];
    const run = fakeRun(h, [], prompts);
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 0, skipped: 1, absorbed: 0, failed: 0, escalated: 1 });
    assert.match(out, /landed 0 · skipped 1 · absorbed 0 · failed 0 · escalated 1 · stop: no unblocked, untried ticket/);
    assert.equal(gh.closes.length, 0, "a skipped ticket is never closed");
    assert.equal(h.rev("main"), h.rev("HEAD"), "main never moved");
    assert.equal(err.includes("AFK sync"), false, "endOfRunSync is not even called for an empty session");
    assert.match(prompts[0], /print `AFK⏸ #<n> blocked`/, "the prompt carries the blocked-ticket protocol");
    assert.match(prompts[0], /# AFK run/, "the template body (fallback here) follows the context block");
  } finally {
    h.cleanup();
  }
});
