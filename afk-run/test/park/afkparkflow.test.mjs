import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, fakeGh } from "../afkqueue/afkqueue-helpers.mjs";
import { parkOwnStrand, parkSpentStrand, parkedOutcome } from "../../src/afkparkflow.mjs";
import { parkedBranches } from "../../src/afkparked.mjs";

const SHELL = ".github/scripts/foo.sh";
const SYNC = { outcome: "refused", kind: "untraceable", detail: `untraceable: ${SHELL}` };

function setup() {
  const h = fixture();
  h.git(["add", ".gitignore"]);
  h.git(["commit", "-q", "-m", "track the ignore file"]);
  h.commitStagingAt(SHELL, "#710: shell", "echo\n");
  const out = [];
  return { h, out, errOut: { write: (s) => out.push(s) }, gh: fakeGh(), file: async () => ({ number: 9, status: "filed" }) };
}

test("parkOwnStrand parks an own strand, relabels and announces it", async () => {
  const { h, out, errOut, gh, file } = setup();
  try {
    const rec = await parkOwnStrand({ gh, root: h.dir, ticket: 710, sync: SYNC, startTip: null, file, errOut });
    assert.equal(rec.ref, "afk/parked/710");
    assert.deepEqual(parkedBranches(h.dir).map((p) => p.ticket), [710]);
    assert.deepEqual(gh.edits.map((e) => e.addLabel), ["ready-for-human"]);
    assert.match(out.join(""), /bug #9 filed/);
  } finally {
    h.cleanup();
  }
});

test("parkOwnStrand records a decline reason when classification throws", async () => {
  const { h, out, errOut, gh, file } = setup();
  try {
    const declined = {};
    const rec = await parkOwnStrand({ gh, root: h.dir, ticket: 710, sync: undefined, startTip: null, file, errOut, declined });
    assert.equal(rec, null);
    assert.match(declined.reason, /^classifying the refusal failed: /);
    assert.match(out.join(""), /classifying the refusal for parking failed/);
  } finally {
    h.cleanup();
  }
});

test("parkSpentStrand declines without an owner, parks once the budget is spent", async () => {
  const { h, out, errOut, gh, file } = setup();
  try {
    const state = { strand: null };
    const args = { gh, root: h.dir, state, sync: SYNC, budgetSpent: true, file, errOut };
    assert.equal(await parkSpentStrand({ ...args, budgetSpent: false }), null);
    assert.equal(await parkSpentStrand(args), null);
    assert.match(out.join(""), /no recorded owner/);
    state.strand = { ticket: 710, startTip: null };
    const rec = await parkSpentStrand(args);
    assert.equal(rec.ticket, 710);
    assert.equal(state.strand, null);
    assert.equal(state.repairFailures, 0);
  } finally {
    h.cleanup();
  }
});

test("parkSpentStrand parks every commit since the strand base, whatever tickets they carry", async () => {
  const { h, errOut, gh, file } = setup();
  try {
    const state = { strand: { ticket: 999, startTip: null } };
    const rec = await parkSpentStrand({ gh, root: h.dir, state, sync: SYNC, budgetSpent: true, file, errOut });
    assert.equal(rec.ticket, 999);
    assert.deepEqual(rec.tickets, [710]);
    assert.deepEqual(parkedBranches(h.dir).map((p) => [p.ticket, p.tickets]), [[999, [710]]]);
    assert.deepEqual(gh.edits.map((e) => e.number).sort(), [710, 999]);
  } finally {
    h.cleanup();
  }
});

test("parkedOutcome skips non-refusals and parks a refused own strand", async () => {
  const { h, errOut, gh, file } = setup();
  try {
    const turn = { ghFn: gh, root: h.dir, errOut, night: { parkedTonight: [] } };
    const summary = { skipped: 0 };
    const state = { strand: null, lastRefusal: { x: 1 } };
    assert.equal(await parkedOutcome({ sync: { outcome: "landed" }, ticket: 710, turn, startTip: null, state, summary, file }), null);
    assert.equal(await parkedOutcome({ sync: SYNC, ticket: null, turn, startTip: null, state, summary, file }), null);
    const res = await parkedOutcome({ sync: SYNC, ticket: 710, turn, startTip: null, state, summary, file });
    assert.deepEqual(res, { next: "continue" });
    assert.deepEqual(turn.night.parkedTonight, [710]);
    assert.equal(summary.skipped, 1);
    assert.equal(state.lastRefusal, null);
    assert.equal(state.strand, null);
  } finally {
    h.cleanup();
  }
});

test("parkedOutcome stops when the parked ref already exists", async () => {
  const { h, errOut, gh, file } = setup();
  try {
    const turn = { ghFn: gh, root: h.dir, errOut, night: { parkedTonight: [] } };
    const summary = { failed: 0, skipped: 0 };
    const state = { strand: null };
    await parkedOutcome({ sync: SYNC, ticket: 710, turn, startTip: null, state, summary, file });
    h.commitStagingAt(SHELL, "#710: again", "echo2\n");
    const res = await parkedOutcome({ sync: SYNC, ticket: 710, turn, startTip: null, state, summary, file });
    assert.equal(res.next, "stop");
    assert.equal(summary.failed, 1);
  } finally {
    h.cleanup();
  }
});

test("parkOwnStrand returns a breach when the parked ref exists", async () => {
  const { h, errOut, gh, file } = setup();
  try {
    await parkOwnStrand({ gh, root: h.dir, ticket: 710, sync: SYNC, startTip: null, file, errOut });
    h.commitStagingAt(SHELL, "#710: again", "echo2\n");
    const res = await parkOwnStrand({ gh, root: h.dir, ticket: 710, sync: SYNC, startTip: null, file, errOut });
    assert.deepEqual(res, { breach: true, ticket: 710, ref: "afk/parked/710" });
  } finally {
    h.cleanup();
  }
});

test("parkOwnStrand records and logs a spent-budget decline, silent when the budget is not spent", async () => {
  const { h, out, errOut, gh, file } = setup();
  try {
    const sync = { outcome: "refused", kind: "plumbing", detail: "x" };
    const quiet = {};
    assert.equal(await parkOwnStrand({ gh, root: h.dir, ticket: 710, sync, startTip: null, file, errOut, declined: quiet }), null);
    assert.equal(quiet.reason, undefined);
    assert.equal(out.length, 0);
    const declined = {};
    assert.equal(await parkOwnStrand({ gh, root: h.dir, ticket: 710, sync, startTip: null, file, errOut, budgetSpent: true, declined }), null);
    assert.match(declined.reason, /not a kind that parks|blame verdict/);
    assert.match(out.join(""), /not parked — repair budget spent/);
  } finally {
    h.cleanup();
  }
});

test("parkSpentStrand returns a decline carrying its reason", async () => {
  const { h, errOut, gh, file } = setup();
  try {
    const state = { strand: { ticket: 710, startTip: null } };
    const res = await parkSpentStrand({ gh, root: h.dir, state, sync: { ...SYNC, detail: undefined }, budgetSpent: true, file, errOut });
    assert.equal(res.decline.ticket, 710);
    assert.equal(typeof res.decline.reason, "string");
    assert.notEqual(res.decline.reason, "");
  } finally {
    h.cleanup();
  }
});
