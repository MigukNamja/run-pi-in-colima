/**
 * closure fail-softness per issue, the straggler deferral, the final-turn guard, a rejected run reconciling what landed, and the pinned base that never leaks
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  agentSession, HEALTHY_SESSION, ERRORED_SESSION, runQ,
  greenGate,
} from "./afkqueue-helpers.mjs";

test("#418 budget: the absorb session rides outside AFK_MAX_TICKETS — one ticket session still runs after it", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "stranded work from an earlier refusal", "staging\\n");
    h.commitFixed("main", "main moved under it", "main\\n");
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.absorbResolved(), (p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)], prompts);
    const { r, out } = await runQ(h, { gh, run, maxTickets: 1, suiteGate: greenGate });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 1, failed: 0 }, "the absorb landed the old strand; the single budgeted ticket session landed after it");
    assert.equal(prompts.length, 2, "the absorb session plus one ticket session");
    assert.match(prompts[0], /absorb session/);
    assert.match(out, /stop: AFK_MAX_TICKETS reached \(1 ticket session this invocation\)/);
  } finally {
    h.cleanup();
  }
});


test("#260 closure: fail-soft per issue — one close failing leaves it open, warns, and never fails the invocation", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }, { number: 261, title: "b" }], failClose: [261] });
    const run = fakeRun(h, [() => {
      h.commitStaging("#260: first");
      h.commitStaging("#261: second");
    }]);
    const { r, out, err } = await runQ(h, { gh, run, maxTickets: 1 });
    assert.equal(r.exitCode, 0, "closure failures are fail-soft — the commits already reached the host branch");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(out, /AFK✔ #260 closed on merge/);
    assert.match(err, /closing #261 failed — it stays open; the push straggler check closes it after the next landing/);
    assert.deepEqual(gh.closes.map((c) => c.number), [260, 261], "both were attempted");
  } finally {
    h.cleanup();
  }
});

test("#260 closure: a tracker state query that fails leaves the issue open with the straggler deferral", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }], failView: [260] });
    const run = fakeRun(h, [() => h.commitStaging("#260: work")]);
    const { r, err } = await runQ(h, { gh, run, maxTickets: 1 });
    assert.equal(r.exitCode, 0, err);
    assert.equal(gh.closes.length, 0, "never close blind");
    assert.match(err, /tracker state for #260 unavailable — leaving it open for the push straggler check/);
  } finally {
    h.cleanup();
  }
});


test("#260 guard: an errored final turn still syncs and closes what landed, then the queue ends normally", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [() => h.commitStaging("#260: work done before the model died")], [],
      { iterations: [{ sessionId: "s1" }] });
    const { r, err } = await runQ(h, { gh, run, agent: agentSession(ERRORED_SESSION) });
    assert.equal(r.exitCode, 0, "the work landed, so the errored turn is not the invocation's failure");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(err, /final model turn errored \(model exploded\)/);
    assert.equal(h.rev("main"), h.rev("HEAD"), "the landed work still syncs (the guard is deferred until after the sync)");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "close-implies-merged holds even for an errored turn");
    assert.notEqual(h.rev(BRANCH), null, "deleteOnSuccess is false on the guard path — the branch survives for diagnosis");
  } finally {
    h.cleanup();
  }
});

test("#260 guard: a healthy session is never flagged (the guard must not break a good run)", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [() => h.commitStaging("#260: work")]);
    const { r } = await runQ(h, { gh, run, maxTickets: 1, agent: agentSession(HEALTHY_SESSION) });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});


test("#260 rejected run: run() rejecting after a successful run reconciles the commits and closes the landed ticket", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = async () => {
      h.commitStaging("#260: the work");
      throw new Error("release failed after a successful run (upstream #1048)");
    };
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, "the commits landed, so the rejection does not end the invocation as a failure");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(err, /AFK run rejected: release failed/);
    assert.match(err, /landed anyway, so the queue moves on/);
    assert.equal(h.rev("main"), h.rev("HEAD"), "the staging branch's commits were reconciled onto main");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the landed work is closed — close-implies-merged");
    assert.notEqual(h.rev(BRANCH), null, "the reconcile path never deletes the branch");
  } finally {
    h.cleanup();
  }
});


test("#564: the launcher's pinned base never leaks into a fixture repo, so an ambient AFKREPORT_BASE cannot no-op the sync", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({ issues: [{ number: 260, title: "a" }] });
    const run = fakeRun(h, [() => h.commitStaging("#260: the work")], []);
    process.env.AFKREPORT_BASE = "0000000000000000000000000000000000000000";
    const { r } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "an unreadable ambient base must not silence the boundary");
    assert.deepEqual(gh.closes.map((c) => c.number), [260], "the landed work is still closed — close-implies-merged");
  } finally {
    const prev = process.env.AFKREPORT_BASE;
    if (prev === undefined) delete process.env.AFKREPORT_BASE;
    else process.env.AFKREPORT_BASE = prev;
    h.cleanup();
  }
});
