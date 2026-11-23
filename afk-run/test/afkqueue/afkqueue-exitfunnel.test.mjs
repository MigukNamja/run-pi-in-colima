/**
 * the exit funnel: tracker failures leave the refusal record as the floor, merged strands close at startup, failing comments and closes stay diagnosed
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRANCH, fixture, fakeGh, fakeRun,
  runQ,
} from "./afkqueue-helpers.mjs";

test("#483 exit funnel: a tracker failure filing the merge-blocked bug leaves the refusal record as the floor", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#483: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = async (args) => {
      if (args[0] === "issue" && args[1] === "list") throw new Error("gh: list down");
      return fakeGh({})(args);
    };
    const run = async () => {
      throw new Error("session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.match(err, /the merge-blocked bug could not be filed — gh failed \(gh: list down\)/);
    assert.match(out, /bug blocked/, "the summary piece reports the filing as blocked");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
    assert.notEqual(h.rev(BRANCH), null, "the commits stay stranded for the next invocation");
  } finally {
    h.cleanup();
  }
});

test("#483 sweep: a merge-blocked bug whose recorded refs are all closed and whose staging is gone closes at startup", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${"cd".repeat(20)} -->\nrefs: #481, #482\nrepair attempts failed: 1`, labels: ["ready-for-human"] }],
      states: { 481: "CLOSED", 482: "CLOSED" },
      blocked: { 500: 1 },
    });
    const prompts = [];
    const run = fakeRun(h, [], prompts);
    const { r } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    const close = gh.closes.find((c) => c.number === 500);
    assert.ok(close, "the drained-refs closer fired at the startup sweep");
    assert.match(close.comment, /every recorded ticket ref \(#481, #482\) is closed/);
    assert.match(close.comment, /patch-equivalent/);
    assert.equal(prompts.length, 0, "no session ran — the sweep alone settled it");
  } finally {
    h.cleanup();
  }
});

test("#483 sweep: a merged-tip bug whose close fails stays open and is diagnosed at both sweeps", async () => {
  const h = fixture();
  try {
    const tip = h.commitStaging("#483: landed work");
    h.git(["merge", "--ff-only", BRANCH]);
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${tip} -->\nrefs: #300\nrepair attempts failed: 0`, labels: ["ready-for-human"] }],
      failClose: [500],
      blocked: { 500: 1 },
    });
    const run = fakeRun(h, []);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    const failures = err.match(/closing the merge-blocked bug #500 failed — gh: simulated close failure; it stays open and retries at the next startup\/pre-pick/g) ?? [];
    assert.ok(failures.length >= 1, "the close failure is diagnosed");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});

test("#483 exit funnel: a failing comment on the existing merge-blocked bug is diagnosed and reported blocked", async () => {
  const h = fixture();
  try {
    h.commitFixed(BRANCH, "#483: last invocation's refused work", "staging\n");
    h.commitFixed("main", "main moved after the refusal", "main\n");
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — non-ff", body: `<!-- afk:merge-blocked tip=${h.rev(BRANCH)} -->\nrepair attempts failed: 0`, labels: ["ready-for-human"] }],
      failComment: [500],
    });
    const run = async () => {
      throw new Error("absorb session exploded");
    };
    const { r, out, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.match(err, /filing the merge-blocked bug failed — gh: simulated comment failure; the refusal record and the guide remain the floor/);
    assert.match(out, /bug #500 blocked/, "the known bug number survives the failed update");
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 1 });
  } finally {
    h.cleanup();
  }
});

test("#483 sweep: a drained-refs close that fails is diagnosed and the bug stays open", async () => {
  const h = fixture();
  try {
    const gh = fakeGh({
      issues: [{ number: 500, title: "AFK cannot merge afk/staging to main — suite", body: `<!-- afk:merge-blocked tip=${"cd".repeat(20)} -->\nrefs: #481, #482\nrepair attempts failed: 1`, labels: ["ready-for-human"] }],
      states: { 481: "CLOSED", 482: "CLOSED" },
      failClose: [500],
      blocked: { 500: 1 },
    });
    const run = fakeRun(h, [], []);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0);
    assert.match(err, /closing the merge-blocked bug #500 failed — gh: simulated close failure; it stays open and retries at the next startup\/pre-pick/);
    assert.deepEqual(r.summary, { landed: 0, skipped: 0, absorbed: 0, failed: 0 });
  } finally {
    h.cleanup();
  }
});
