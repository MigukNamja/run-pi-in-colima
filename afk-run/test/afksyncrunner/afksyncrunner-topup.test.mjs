import { test, describe, before, after, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runCandidateHostGate } from "../../src/afksync.mjs";
import { BRANCH, makeAfksyncrunnerFixture, collector, runSync, greenGate } from "./afksyncrunner-kit.mjs";
import { commitLandedTicket, commitPendingTicket, plantSuitePass, greenDeepGate, existsDeep } from "./afksyncrunner-kit2.mjs";

test("#663 the candidate host gate's own reuse branch tops up the missing capture — a reused candidate green always has a basis", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const tip = h.commitOn();
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    plantSuitePass(h, { tip, head: h.rev("main"), tree });
    const captureMarks = join(h.dir, "capture-marks.txt");
    const gate = {
      gitVersion: "git version 2.39.5",
      installArgv: [],
      testArgv: ["true"],
      captureArgv: ["sh", "-c", `printf 'x\\n' >> ${captureMarks}; node fake-capture.cjs`],
      timeoutSecs: 5,
    };
    const c = collector();
    const res = await runCandidateHostGate({ root: h.dir, tree, tip, head: h.rev("main"), gate, out: c.stream });
    assert.deepEqual(res, { reused: true });
    assert.match(c.text(), /capturing coverage first/);
    assert.equal(existsSync(captureMarks), true, "the capture ran at the candidate phase too — the reuse never skips it");
  } finally {
    h.cleanup();
  }
});

test("#542 the deep gate runs on the crossing publish — four landed tickets plus the pending one reaches five — and a green run records the pass and clears the marker", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    const tip = commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath) });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(h.rev("main"), tip, "the green deep gate lets the crossing publish land");
    const marks = readFileSync(marksPath, "utf8").trim().split("\n");
    assert.equal(marks.length, 1, `the deep gate ran exactly once for this landing: ${stderr}`);
    const tipTree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    assert.equal(marks[0], tipTree, "the deep gate tests the publishable tree — the staging tip's tree on the fast-forward path");
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "last-deep-pass.json"), "utf8"));
    assert.deepEqual(rec, { tip, head: mainBefore, tree: tipTree, testedAt: rec.testedAt }, "the deep pass records the tested tree and both tips");
    assert.match(rec.testedAt, /^\d{4}-\d{2}-\d{2}T/, "the record is timestamped");
    assert.equal(existsDeep(h, "deepRequired"), false, "the pass clears the deepRequired marker");
    assert.match(stderr, /5 tickets, threshold 5/);
    assert.match(stderr, /AFK_DEEP_MIN_TICKETS/);
    assert.match(stderr, /RPI_E2E=1 bash test\/e2e\/smoke\.sh/);
  } finally {
    h.cleanup();
  }
});

test("#542 four distinct landed tickets do not trigger the deep gate — the threshold is not met and no marker is written", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    for (const n of [101, 102, 103]) commitLandedTicket(h, n);
    commitPendingTicket(h, 104);
    const marksPath = join(h.dir, ".sandcastle", "deep-marks.txt");
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: greenDeepGate(marksPath) });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    const marks = existsDeep(h, "deep-marks.txt") ? readFileSync(marksPath, "utf8").trim().split("\n") : [];
    assert.equal(marks.length, 0, "the deep gate never ran below the threshold");
    assert.equal(existsDeep(h, "deepRequired"), false, "no marker below the threshold");
    assert.doesNotMatch(stderr, /host full system test/);
  } finally {
    h.cleanup();
  }
});

describe("#542 a red deep gate refuses the crossing publish: no landing, the marker stands, no pass recorded, kind deep", () => {
  let h, tip, mainBefore, ran, rec;
  before(async () => {
    h = makeAfksyncrunnerFixture();
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    tip = commitPendingTicket(h, 105);
    mainBefore = h.rev("main");
    const gate = { argv: ["sh", "-c", "echo deep-gate-explosion >&2; exit 7"], minTickets: 5, timeoutSecs: 5 };
    ran = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "deepRequired"), "utf8"));
  });
  after(() => h?.cleanup());

  it("refuses with kind deep and publishes nothing", () => {
    assert.equal(ran.r.outcome, "refused");
    assert.equal(ran.r.kind, "deep", `stderr: ${ran.stderr}`);
    assert.equal(ran.r.deleted, false, "a refusal never deletes the staging branch");
    assert.equal(h.rev("main"), mainBefore, "nothing published — the crossing is held on afk/staging");
    assert.equal(h.rev(BRANCH), tip, "the staging branch survives");
  });

  it("leaves the marker standing and records no pass", () => {
    assert.equal(rec.landed, 5, "the marker records the union count that triggered the requirement");
    assert.equal(rec.minTickets, 5);
    assert.deepEqual(rec.pending, [105]);
    assert.equal(existsDeep(h, "last-deep-pass.json"), false, "a failed run records nothing — no pass to reuse");
  });

  it("guides toward the repair session with the captured gate output", () => {
    assert.match(ran.stderr, /the deepRequired marker stands/);
    assert.match(ran.stderr, /no publish and no success summary/);
    assert.match(ran.stderr, /deep-gate-explosion/, "the captured gate output reaches the guide");
    assert.match(ran.stderr, /repair session/);
  });
});

test("#542 a deep gate that wedges past its hard bound is killed — a refusal, never a silent skip, and the marker stands", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    for (const n of [101, 102, 103, 104]) commitLandedTicket(h, n);
    commitPendingTicket(h, 105);
    const mainBefore = h.rev("main");
    const gate = { argv: ["sleep", "30"], minTickets: 5, timeoutSecs: 2 };
    const { r, stderr } = await runSync(h, { suiteGate: greenGate, deepGate: gate });
    assert.equal(r.outcome, "refused");
    assert.equal(r.kind, "deep", `stderr: ${stderr}`);
    assert.match(stderr, /exceeded the hard 2s bound/);
    assert.match(stderr, /AFK_DEEP_TIMEOUT_SECS/);
    assert.equal(h.rev("main"), mainBefore, "nothing published");
    assert.equal(existsDeep(h, "deepRequired"), true, "a timeout leaves the marker set — the requirement survives the kill");
    assert.equal(existsDeep(h, "last-deep-pass.json"), false, "a timed-out run records nothing");
  } finally {
    h.cleanup();
  }
});
