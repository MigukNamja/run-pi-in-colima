/**
 * the deep gate: the marker persists once the run's distinct landed tickets reach the threshold, and its red refuses the landing into a repair session
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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
    const run = fakeRun(h, [() => h.commitStaging("#260: the crossing work"), () => {}, () => {}], prompts);
    const { r, out, err } = await runQ(h, { gh, run, deepGate: { argv: ["sh", "-c", "echo deep-explosion >&2; exit 7"], minTickets: 5, timeoutSecs: 5 } });
    assert.equal(r.exitCode, 1, `the run ends failed: out=${out} err=${err}`);
    assert.equal(r.summary.failed >= 1, true, "the refusal is a failure, not a success declaration");
    assert.deepEqual(gh.closes.map((c) => c.number), [], "nothing landed — the crossing ticket stays open");
    assert.equal(prompts.length, 3, "the ticket session ran, then the refusal's two repair sessions");
    assert.match(prompts[1], /refusal kind: deep/, "the repair row names the deep gate as the refusal's reason");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "deepRequired"), "utf8"));
    assert.equal(rec.landed, 5, "the failed gate leaves the marker set");
    const bug = gh.creates.find((c) => /merge/i.test(c.title ?? ""));
    assert.ok(bug, "the stranded commits file the merge-blocked bug");
    assert.ok((bug.labels ?? []).includes("ready-for-human"), "two failed repair sessions spend the budget: the exit sweep hands the deep refusal's bug to a human");
  } finally {
    h.cleanup();
  }
});

function networkGate(dir, script) {
  const counter = join(dir, "deep-runs");
  const body = `echo run >> '${counter}'; n=$(($(wc -l < '${counter}'))); ${script}`;
  return { counter, gate: { argv: ["sh", "-c", body], minTickets: 5, timeoutSecs: 5 } };
}

async function crossingRun(h, deepGate, sessions) {
  for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
  const gh = fakeGh({ issues: [{ number: 260, title: "the crossing ticket" }] });
  const prompts = [];
  const run = fakeRun(h, [() => h.commitStaging("#260: the crossing work"), ...sessions], prompts);
  const res = await runQ(h, { gh, run, deepGate });
  return { ...res, gh, prompts };
}

const runsOf = (counter) => readFileSync(counter, "utf8").trim().split("\n").length;

test("#853 a transient network failure then a pass retries the deep gate once, lands, and clears the marker", async () => {
  const h = fixture();
  try {
    const { counter, gate } = networkGate(h.dir, 'if [ "$n" = 1 ]; then echo "urllib.error.URLError: Read timed out" >&2; exit 1; fi; exit 0');
    const { r, out, err, gh, prompts } = await crossingRun(h, gate, []);
    assert.equal(r.exitCode, 0, `out=${out} err=${err}`);
    assert.deepEqual(gh.closes.map((c) => c.number), [260]);
    assert.equal(prompts.length, 1, "no repair session was spent");
    assert.equal(runsOf(counter), 2, "the gate ran twice");
    assert.match(out + err, /network failure; retrying once\.\n\s+URLError/, "the retry is logged with the matched signature");
    assert.ok(existsSync(join(h.dir, ".sandcastle", "last-deep-pass.json")), "the pass is recorded");
  } finally {
    h.cleanup();
  }
});

test("#853 a real red is not retried and keeps the repair session", async () => {
  const h = fixture();
  try {
    const { counter, gate } = networkGate(h.dir, "echo assertion-failed >&2; exit 7");
    const { r, out, err, prompts, gh } = await crossingRun(h, gate, [() => {}, () => {}]);
    assert.equal(r.exitCode, 1);
    assert.deepEqual(gh.closes.map((c) => c.number), []);
    assert.equal(prompts.length, 3, "both repair sessions ran");
    assert.equal(runsOf(counter), 3, "one run at the boundary, one per repaired tree — never an in-place retry");
    assert.doesNotMatch(out + err, /transient network failure/);
  } finally {
    h.cleanup();
  }
});

test("#853 two network failures refuse as transient network, keep the marker, and spend no repair session", async () => {
  const h = fixture();
  try {
    const { counter, gate } = networkGate(h.dir, 'echo "Connection reset by peer" >&2; exit 1');
    const { r, prompts, gh } = await crossingRun(h, gate, []);
    assert.equal(r.exitCode, 1);
    assert.deepEqual(gh.closes.map((c) => c.number), []);
    assert.equal(prompts.length, 1, "no repair session for a transient network refusal");
    assert.equal(runsOf(counter), 2, "exactly one retry");
    assert.ok(existsSync(join(h.dir, ".sandcastle", "deepRequired")), "the marker stands");
  } finally {
    h.cleanup();
  }
});
