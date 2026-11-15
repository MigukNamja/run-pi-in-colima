/**
 * the deep gate: the marker persists once the run's distinct landed tickets reach the threshold, and its red refuses the landing into a repair session
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fixture, commitLandedTicket, fakeGh, fakeRun,
  runQ,
} from "./afkqueue-helpers.mjs";

test("#542 ticket close persists the deepRequired marker once the run's distinct landed tickets reach the threshold", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const gh = fakeGh({ issues: [{ number: 260, title: "the crossing ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the crossing work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    assert.deepEqual(gh.closes.map((c) => c.number), [260]);
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "deepRequired"), "utf8"));
    assert.equal(rec.landed, 5, "the marker records the post-close landed count — five distinct tickets");
    assert.equal(rec.minTickets, 5);
    assert.match(rec.requiredAt, /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    h.cleanup();
  }
});

test("#542 four distinct landed tickets after a landing persist no deepRequired marker — the threshold is not met", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103]) commitLandedTicket(h, n);
    const gh = fakeGh({ issues: [{ number: 260, title: "the fourth ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the fourth ticket's work")], prompts);
    const { r, err } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 0, err);
    assert.deepEqual(r.summary, { landed: 1, skipped: 0, absorbed: 0, failed: 0 });
    let threw = false;
    try {
      readFileSync(join(h.dir, ".sandcastle", "deepRequired"));
    } catch {
      threw = true;
    }
    assert.ok(threw, "no marker below the threshold");
  } finally {
    h.cleanup();
  }
});

test("#542 a red deep gate at the boundary refuses the landing: the run is not successful, the ticket stays open, and the refusal spends its repair session", async () => {
  const h = fixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const gh = fakeGh({ issues: [{ number: 260, title: "the crossing ticket" }] });
    const prompts = [];
    const run = fakeRun(h, [() => h.commitStaging("#260: the crossing work"), () => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run, deepGate: { argv: ["sh", "-c", "echo deep-explosion >&2; exit 7"], minTickets: 5, timeoutSecs: 5 } });
    assert.equal(r.exitCode, 1, `the run ends failed: out=${out} err=${err}`);
    assert.equal(r.summary.failed >= 1, true, "the refusal is a failure, not a success declaration");
    assert.deepEqual(gh.closes.map((c) => c.number), [], "nothing landed — the crossing ticket stays open");
    assert.equal(prompts.length, 2, "the ticket session ran, then the refusal's one repair session");
    assert.match(prompts[1], /classified reason: deep/, "the repair row names the deep gate as the refusal's reason");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "deepRequired"), "utf8"));
    assert.equal(rec.landed, 5, "the failed gate leaves the marker set");
    const bug = gh.creates.find((c) => /merge/i.test(c.title ?? ""));
    assert.ok(bug, "the stranded commits file the merge-blocked bug");
    assert.ok((bug.labels ?? []).includes("ready-for-agent"), "the deep refusal's bug is ready-for-agent — the next session repairs it");
  } finally {
    h.cleanup();
  }
});
