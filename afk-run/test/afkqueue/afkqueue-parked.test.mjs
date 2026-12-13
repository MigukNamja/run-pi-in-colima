/**
 * Seam: afkqueue's park-at-boundary-refusal (#710) — a session whose OWN commits are unlandable (untraceable or
 * capability) is moved off afk/staging onto afk/parked/<ticket> by a journaled ref move, so the next ticket lands.
 * Every other kind, and every verdict but "own", leaves the strand where it is.
 */
import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, fixture, fakeGh, fakeRun, runQ, redGate, greenGate, landedIssueNumbers, stagingStranded, seeded } from "./afkqueue-helpers.mjs";
import { parkOwnStrand } from "../../src/afkparkflow.mjs";
import { parkStrand, reconcileParking, parkedBranches } from "../../src/afkparked.mjs";

const SHELL = ".github/scripts/foo.sh";
const PARKED = "afk/parked/710";

describe("#710 an own untraceable session is parked and the next ticket lands on the pre-refusal tip", () => {
  let h, gh, ran, parkedTip, err;
  before(async () => {
    h = seeded();
    gh = fakeGh({ issues: [{ number: 710, title: "shell", labels: ["ready-for-agent"] }, { number: 711, title: "clean" }] });
    const run = fakeRun(h, [() => h.commitStagingAt(SHELL, "#710: shell", "echo\n"), () => h.commitStagingAt("src/ok.mjs", "#711: ok", "export {};\n")]);
    const outcome = await runQ(h, { gh, run, humanOnlyEnv: "1" });
    ran = outcome.r;
    err = outcome.err;
    parkedTip = h.rev(PARKED);
  });
  after(() => h?.cleanup());

  it("lands the clean ticket while the shell ticket parks", () => {
    assert.deepEqual(ran.summary, { landed: 1, skipped: 1, absorbed: 0, failed: 0 });
    assert.equal(h.git(["log", "-1", "--format=%s", PARKED]), "#710: shell");
    assert.equal(h.rev(BRANCH), null, "staging was absent before the session and is absent after the landing");
    assert.match(h.git(["log", "--format=%s", "main"]), /#711: ok/);
    assert.doesNotMatch(h.git(["log", "--format=%s", "main"]), /#710:/, "the parked ticket never reaches main by itself");
  });

  it("files one bug naming ticket, kind and both tips and relabels the ticket", () => {
    assert.deepEqual(gh.closes.map((c) => c.number), [711], "a ticket closes only when its subject reaches main");
    assert.deepEqual(gh.edits.filter((e) => e.number === 710).map((e) => [e.addLabel, e.removeLabel]), [["ready-for-human", "ready-for-agent"]]);
    assert.equal(gh.creates.length, 1);
    assert.ok(gh.creates[0].body.includes(`afk:parked ref=${PARKED} ticket=710 kind=untraceable start=none tip=${parkedTip}`), "the bug body names ticket, kind and both tips");
  });

  it("never deletes the parked ref and reports the park", () => {
    assert.match(err, /parked on afk\/parked\/710/);
    assert.equal(landedIssueNumbers(h.dir).has(710), false, "a parked subject is not landed");
    assert.equal(stagingStranded(h.dir).stranded, false);
    assert.equal(h.rev(PARKED), parkedTip, "the staging cleanup never deletes a parked ref");
    assert.deepEqual(parkedBranches(h.dir), [{ ticket: 710, ref: PARKED, tip: parkedTip, tickets: [710] }]);
  });
});

test("#710 a coverage refusal is not parked — the strand stays on staging for the repair session", async () => {
  const h = seeded();
  try {
    const gh = fakeGh({ issues: [{ number: 712, title: "dark" }] });
    const run = fakeRun(h, [() => h.commitStagingAt("src/dark.mjs", "#712: dark", "export const a = 1;\n"), null]);
    const suiteGate = { ...greenGate, captureArgv: ["node", "fake-capture.cjs", "--dark"] };
    const { err } = await runQ(h, { gh, run, suiteGate });
    assert.deepEqual(parkedBranches(h.dir), []);
    assert.notEqual(h.rev(BRANCH), null, "the dark lines stay where the repairing session can reach them");
    assert.doesNotMatch(err, /parked on/);
    assert.equal(gh.edits.filter((e) => e.addLabel === "ready-for-human" && e.number === 712).length, 0);
  } finally {
    h.cleanup();
  }
});

test("#710 an unattributable refusal moves nothing: the refusal is recorded and the bug filed as before", async () => {
  const h = seeded();
  try {
    const gh = fakeGh({ issues: [{ number: 713, title: "red" }] });
    const run = fakeRun(h, [() => h.commitStagingAt("src/x.mjs", "#713: red", "export {};\n"), null]);
    const { r } = await runQ(h, { gh, run, suiteGate: redGate });
    assert.equal(r.exitCode, 1);
    assert.deepEqual(parkedBranches(h.dir), []);
    assert.equal(h.git(["rev-list", "--count", `main..${BRANCH}`]), "1");
    assert.equal(gh.creates.length, 1);
    assert.doesNotMatch(gh.creates[0].body, /afk:parked/);
  } finally {
    h.cleanup();
  }
});

test("#710 the park flow refuses to park without a ticket or against a verdict that is not own", async () => {
  const h = seeded();
  try {
    h.commitStagingAt(SHELL, "#710: shell", "echo\n");
    const base = { gh: fakeGh(), root: h.dir, startTip: null, file: async () => null, errOut: { write() {} } };
    assert.equal(await parkOwnStrand({ ...base, ticket: 710, sync: { kind: "coverage", detail: `untraceable: ${SHELL}` } }), null);
    assert.equal(await parkOwnStrand({ ...base, ticket: 710, sync: { kind: "capability", detail: "names no path" } }), null);
    assert.deepEqual(parkedBranches(h.dir), []);
  } finally {
    h.cleanup();
  }
});

describe("#710 a crash between the two ref updates reconciles from the journal exactly once", () => {
  let h, first, tip, parkedAfterCrash, stagingAfterCrash, journalExists, reconcileOne, reconcileTwo, branchAfterReconcile, parkedAfterReconcile, parkedCount, afterParked, nightErr;
  before(async () => {
    h = seeded();
    first = h.commitStaging("#700: earlier");
    tip = h.commitStagingAt(SHELL, "#710: shell", "echo\n");
    assert.throws(() => parkStrand({ root: h.dir, ticket: 710, kind: "untraceable", startTip: first, between: () => { throw new Error("killed"); } }), /killed/);
    parkedAfterCrash = h.rev(PARKED);
    stagingAfterCrash = h.rev(BRANCH);
    journalExists = existsSync(join(h.dir, ".sandcastle", "afk.parked.json"));
    reconcileOne = reconcileParking(h.dir);
    reconcileTwo = reconcileParking(h.dir);
    branchAfterReconcile = h.rev(BRANCH);
    parkedAfterReconcile = h.rev(PARKED);
    parkedCount = h.git(["rev-list", "--count", `main..${PARKED}`]);
    const gh = fakeGh({ issues: [{ number: 710, title: "shell" }] });
    afterParked = parkStrand({ root: h.dir, ticket: 710, kind: "untraceable", startTip: first });
    ({ err: nightErr } = await runQ(h, { gh, run: fakeRun(h, [null]) }));
  });
  after(() => h?.cleanup());

  it("reconciles the crashed park exactly once and duplicates no commit", () => {
    assert.equal(parkedAfterCrash, tip);
    assert.equal(stagingAfterCrash, tip, "the crash left staging un-reset");
    assert.ok(journalExists);
    assert.equal(reconcileOne.outcome, "completed");
    assert.equal(branchAfterReconcile, first);
    assert.equal(parkedAfterReconcile, tip);
    assert.equal(reconcileTwo, null, "a second reconcile finds nothing to do");
    assert.equal(parkedCount, "2", "no commit was duplicated");
  });

  it("refuses a second park for the ticket and the night says nothing of a journal", () => {
    assert.equal(afterParked.parked, false, "a parked ref already exists for the ticket");
    assert.doesNotMatch(nightErr, /journal for #710/);
  });
});

test("#710 a staging move during the park refuses it: expected-old-OID rolls the parked ref back", () => {
  const h = seeded();
  try {
    const first = h.commitStaging("#700: earlier");
    h.commitStagingAt(SHELL, "#710: shell", "echo\n");
    const moved = parkStrand({ root: h.dir, ticket: 710, kind: "capability", startTip: first, between: () => h.commitStaging("#701: concurrent") });
    assert.equal(moved.parked, false);
    assert.equal(moved.undone.outcome, "rolled-back");
    assert.equal(h.rev(PARKED), null);
    assert.equal(h.git(["rev-list", "--count", `main..${BRANCH}`]), "3");
    assert.equal(parkStrand({ root: h.dir, ticket: 0, kind: "capability" }).parked, false);
  } finally {
    h.cleanup();
  }
});
