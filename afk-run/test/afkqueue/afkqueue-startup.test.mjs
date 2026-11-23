/**
 * startup reconcile: the merge-blocked sweep diagnosed not aborted, the stale staging cleanup, the crashed sync absorbed, the final-turn guard's garbage tolerance
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  agentSession, runQ,
} from "./afkqueue-helpers.mjs";

test("#483 startup reconcile: a failing merge-blocked sweep is diagnosed and does not abort the invocation", async () => {
  const h = fixture();
  try {
    let listCalls = 0;
    const failing = async (args) => {
      if (args[0] === "issue" && args[1] === "list" && ++listCalls === 1) throw new Error("gh: startup flake");
      return fakeGh({ issues: [{ number: 484, title: "a" }] })(args);
    };
    const run = fakeRun(h, [(p) => h.commitStaging("#484: work")]);
    const { r, err, out } = await runQ(h, { gh: failing, run });
    assert.equal(r.exitCode, 0, "the sweep failure does not abort the invocation");
    assert.match(err, /the merge-blocked sweep could not query the tracker \(gh: startup flake\) — it retries pre-pick and at the next startup/);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.match(out, /stop: no unblocked, untried ticket/);
  } finally {
    h.cleanup();
  }
});

test("#483 startup reconcile: a stale, fully-merged staging branch is cleaned with a message before the pick", async () => {
  const h = fixture();
  try {
    h.commitStaging("#483: synced long ago");
    h.git(["merge", "--ff-only", BRANCH]);
    const gh = fakeGh({ issues: [{ number: 484, title: "a" }] });
    const run = fakeRun(h, [(p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`)]);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.match(err, /a stale staging branch \(already merged into main\) was removed/);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#483 startup reconcile: a crashed startup sync (the refusal print itself explodes) is treated as a refusal and absorbed", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#483: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = fakeGh({ issues: [{ number: 484, title: "a" }] });
    const prompts = [];
    const run = fakeRun(h, [
      () => h.absorbResolved(),
      (p) => h.commitStaging(`#${p.match(/\*\*Ticket #(\d+):/)[1]}: work`),
    ], prompts);
    const chunks = [];
    const errC = {
      stream: {
        write: (s) => {
          if (String(s).startsWith("==> The AFK run's end-of-run sync refused")) throw new Error("stdout exploded");
          chunks.push(s);
        },
      },
      text: () => chunks.join(""),
    };
    const { r, err } = await runQ(h, { gh, run, errC });
    assert.equal(r.exitCode, 0, err);
    assert.match(err, /the startup boundary sync crashed \(stdout exploded\) — treating it as a refusal; the exit hook files the merge-blocked bug/);
    assert.match(prompts[0], /absorb session/, "the crash is treated as a refusal, so the first session absorbs");
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 1, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#483 final-turn guard: garbage session lines, a session with no assistant turns, and a crashing session reader never flag the run", async () => {
  const h = fixture();
  try {
    const garbageAfterAssistant = [
      JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "stopTool" } }),
      JSON.stringify({ type: "message", message: { role: "user", content: "hi" } }),
      "not json at all",
    ].join("\n") + "\n";
    const gh = fakeGh({ issues: [{ number: 483, title: "a" }] });
    const run = fakeRun(h, [(p) => h.commitStaging("#483: work")]);
    const { r } = await runQ(h, { gh, run, maxTickets: 1, agent: agentSession(garbageAfterAssistant) });
    assert.equal(r.exitCode, 0);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "unparseable trailing lines are skipped, not errors");

    const noAssistant = `${JSON.stringify({ type: "message", message: { role: "user", content: "hi" } })}\n`;
    const gh2 = fakeGh({ issues: [{ number: 484, title: "a" }] });
    const run2 = fakeRun(h, [(p) => h.commitStaging("#484: work")]);
    const { r: r2 } = await runQ(h, { gh: gh2, run: run2, maxTickets: 1, agent: agentSession(noAssistant) });
    assert.equal(r2.exitCode, 0);
    assert.deepEqual(r2.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "no assistant turn at all degrades to healthy");

    const throwing = { sessionStorage: { readHostSession: async () => { throw new Error("reader exploded"); } } };
    const gh3 = fakeGh({ issues: [{ number: 485, title: "a" }] });
    const run3 = fakeRun(h, [(p) => h.commitStaging("#485: work")]);
    const { r: r3 } = await runQ(h, { gh: gh3, run: run3, maxTickets: 1, agent: throwing });
    assert.equal(r3.exitCode, 0);
    assert.deepEqual(r3.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 }, "a crashing session reader degrades to healthy");
  } finally {
    h.cleanup();
  }
});
