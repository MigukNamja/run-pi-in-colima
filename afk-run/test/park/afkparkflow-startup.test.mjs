/**
 * #989: reconcileParkedStartup and landParkedReporting outcomes, plus the announce relabel failure, on real git fixtures
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, fakeGh, greenGate, greenShapeGate, greenDeepGate, redGate } from "../afkqueue/afkqueue-helpers.mjs";
import { landParkedReporting, parkOwnStrand, reconcileParkedStartup } from "../../src/afkparkflow.mjs";
import { parkStrand, parkedBranches } from "../../src/afkparked.mjs";

const SHELL = ".github/scripts/foo.sh";
const SYNC = { outcome: "refused", kind: "untraceable", detail: `untraceable: ${SHELL}` };

function setup() {
  const h = fixture();
  h.git(["add", ".gitignore"]);
  h.git(["commit", "-q", "-m", "track the ignore file"]);
  h.commitStagingAt(SHELL, "#710: shell", "echo\n");
  const out = [];
  return { h, out, errOut: { write: (s) => out.push(s) }, file: async () => ({ number: 9, status: "filed" }) };
}

function writeJournal(h, rec) {
  mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(h.dir, ".sandcastle", "afk.parked.json"), JSON.stringify(rec));
}

test("parkOwnStrand still announces when the ready-for-human relabel fails", async () => {
  const { h, out, errOut, file } = setup();
  try {
    const gh = async () => {
      throw new Error("no label rights");
    };
    const rec = await parkOwnStrand({ gh, root: h.dir, ticket: 710, sync: SYNC, startTip: null, file, errOut });
    assert.equal(rec.ref, "afk/parked/710");
    assert.match(out.join(""), /relabeling #710 ready-for-human failed — no label rights/);
    assert.match(out.join(""), /parked on afk\/parked\/710/);
  } finally {
    h.cleanup();
  }
});

test("reconcileParkedStartup with no journal and nothing parked is silent", async () => {
  const { h, out, errOut, file } = setup();
  try {
    const gh = fakeGh();
    assert.equal(await reconcileParkedStartup({ gh, root: h.dir, file, errOut }), undefined);
    assert.deepEqual(out, []);
    assert.deepEqual(gh.calls, []);
  } finally {
    h.cleanup();
  }
});

test("reconcileParkedStartup reports a failing reconcile and relabels what is parked", async () => {
  const { h, out, errOut, file } = setup();
  try {
    const tip = h.rev("afk/staging");
    writeJournal(h, { ticket: 710, kind: "untraceable", startTip: "1".repeat(40), parkedTip: tip, expectedTip: tip, detail: "" });
    h.git(["update-ref", "refs/heads/afk/parked/710", tip]);
    const gh = fakeGh({ issues: [{ number: 710, title: "t", labels: ["ready-for-agent"] }] });
    await reconcileParkedStartup({ gh, root: h.dir, file, errOut });
    assert.match(out.join(""), /reconciling the parking journal failed .* retries at the next startup/);
    assert.deepEqual(gh.edits.map((e) => e.addLabel), ["ready-for-human"]);
  } finally {
    h.cleanup();
  }
});

test("reconcileParkedStartup rolls back a journal whose ref never landed, without announcing", async () => {
  const { h, out, errOut, file } = setup();
  try {
    const tip = h.rev("afk/staging");
    writeJournal(h, { ticket: 710, kind: "untraceable", startTip: null, parkedTip: tip, expectedTip: tip, detail: "" });
    const gh = fakeGh();
    await reconcileParkedStartup({ gh, root: h.dir, file, errOut });
    assert.match(out.join(""), /parking journal for #710 was rolled-back at startup/);
    assert.doesNotMatch(out.join(""), /unlandable/);
    assert.deepEqual(gh.edits, []);
  } finally {
    h.cleanup();
  }
});

test("reconcileParkedStartup announces a journal it completes", async () => {
  const { h, out, errOut, file } = setup();
  try {
    const tip = h.rev("afk/staging");
    h.git(["update-ref", "refs/heads/afk/parked/710", tip]);
    writeJournal(h, { ticket: 710, kind: "untraceable", startTip: null, parkedTip: tip, expectedTip: tip, detail: "d" });
    const gh = fakeGh({ issues: [{ number: 710, title: "t", labels: ["ready-for-agent"] }] });
    await reconcileParkedStartup({ gh, root: h.dir, file, errOut });
    assert.match(out.join(""), /was completed at startup/);
    assert.match(out.join(""), /#710's own commits are unlandable \(untraceable\)/);
    assert.equal(h.rev("afk/staging"), null);
    assert.deepEqual(parkedBranches(h.dir).map((p) => p.ticket), [710]);
  } finally {
    h.cleanup();
  }
});

function parked() {
  const s = setup();
  assert.equal(parkStrand({ root: s.h.dir, ticket: 710, kind: "capability" }).parked, true);
  return s;
}

const syncArgs = (h, suiteGate) => ({ repoRoot: h.dir, suiteGate, shapeGate: greenShapeGate, deepGate: greenDeepGate, out: { write() {} }, errOut: { write() {} } });

test("landParkedReporting returns an absent ref untouched and never reads the bugs", async () => {
  const { h } = setup();
  try {
    const findBugs = async () => assert.fail("no bug lookup for an absent ref");
    const res = await landParkedReporting({ gh: fakeGh(), root: h.dir, ticket: 710, syncArgs: syncArgs(h, greenGate), findBugs, bugFor: () => null });
    assert.equal(res.outcome, "absent");
  } finally {
    h.cleanup();
  }
});

test("landParkedReporting comments the refusal on the parked bug and leaves the branch", async () => {
  const { h } = parked();
  try {
    const tip = h.rev("afk/parked/710");
    const gh = fakeGh();
    const seen = [];
    const res = await landParkedReporting({
      gh,
      root: h.dir,
      ticket: 710,
      syncArgs: syncArgs(h, redGate),
      findBugs: async () => [{ number: 55 }],
      bugFor: (bugs, t, root, isParked) => (seen.push([bugs, t, isParked]), bugs[0]),
    });
    assert.equal(res.outcome, "refused");
    assert.deepEqual(seen, [[[{ number: 55 }], tip, true]]);
    const call = gh.calls.find((c) => c[1] === "comment");
    assert.equal(call[2], "55");
    assert.match(call[4], /parked landing of afk\/parked\/710 was refused against current main/);
    assert.equal(h.rev("afk/parked/710"), tip);
  } finally {
    h.cleanup();
  }
});

test("landParkedReporting comments nothing when no bug matches the parked tip", async () => {
  const { h } = parked();
  try {
    const gh = fakeGh();
    const res = await landParkedReporting({ gh, root: h.dir, ticket: 710, syncArgs: syncArgs(h, redGate), findBugs: async () => [], bugFor: () => null });
    assert.equal(res.outcome, "refused");
    assert.deepEqual(gh.calls, []);
  } finally {
    h.cleanup();
  }
});
