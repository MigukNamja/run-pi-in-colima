/**
 * Seam: afkqueue's park-after-the-repair-budget (#712) — a suite, shape or coverage refusal of a session's OWN strand
 * parks only once the #267 budget (two failed repairs) is spent; host-environmental refusals stop the night instead; night.md lists the parked refs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, fixture, fakeGh, fakeRun, runQ, landedIssueNumbers, stagingStranded } from "./afkqueue-helpers.mjs";
import { parkedBranches, parkable, repairBudgetSpent } from "../src/afkparked.mjs";
import { parkSpentStrand } from "../src/afkparkflow.mjs";

const HOT = "src/hotspot.mjs";
const PARKED = "afk/parked/712";
const hotShape = { argv: ["sh", "-c", `git cat-file -e ${BRANCH}:${HOT} 2>/dev/null && { echo 'CRITICAL ${HOT}:12 fn_ccn CCN 25 (was 20)' >&2; exit 1; }; exit 0`], timeoutSecs: 5 };

function seeded() {
  const h = fixture();
  h.git(["add", ".gitignore"]);
  h.git(["commit", "-q", "-m", "track the ignore file"]);
  return h;
}

const ticketWork = (h) => () => h.commitStagingAt(HOT, "#712: hot", "export const a = 1;\n");

test("#712 parkable: the budget kinds park only with the budget spent and an own verdict", () => {
  for (const kind of ["suite", "shape", "coverage"]) {
    assert.equal(parkable({ verdict: "own", kind }), false);
    assert.equal(parkable({ verdict: "own", kind, budgetSpent: true }), true);
    assert.equal(parkable({ verdict: "inherited", kind, budgetSpent: true }), false);
    assert.equal(parkable({ verdict: "unattributed", kind, budgetSpent: true }), false);
  }
  for (const kind of ["preflight", "capture", "plumbing", "unknown", "non-ff"]) assert.equal(parkable({ verdict: "own", kind, budgetSpent: true }), false);
  assert.equal(repairBudgetSpent(0), false);
  assert.equal(repairBudgetSpent(1), false);
  assert.equal(repairBudgetSpent(2), true);
});

test("#712 two failed repairs park the strand with its repair commit: no extra bug, the next ticket lands on the pre-strand tip", async () => {
  const h = seeded();
  try {
    const issues = [{ number: 712, title: "hot", labels: ["ready-for-agent"] }, { number: 713, title: "ok", labels: [] }];
    const gh = fakeGh({ issues });
    const mainTip = h.rev("main");
    const run = fakeRun(h, [ticketWork(h), () => h.commitStagingAt(HOT, "#712: repair attempt", "export const a = 2;\n"), () => h.commitStagingAt(HOT, "#712: repair attempt 2", "export const a = 3;\n"), () => h.commitStagingAt("src/ok.mjs", "#713: ok", "export {};\n")]);
    const { r, err } = await runQ(h, { gh, run, shapeGate: hotShape });
    const parkedTip = h.rev(PARKED);
    assert.notEqual(parkedTip, null, err);
    assert.equal(h.git(["rev-list", "--count", `${mainTip}..${PARKED}`]), "3", "ticket and repair commits park together");
    assert.equal(h.git(["log", "-1", "--format=%s", PARKED]), "#712: repair attempt 2");
    assert.match(h.git(["log", "--format=%s", "main"]), /#713: ok/);
    assert.doesNotMatch(h.git(["log", "--format=%s", "main"]), /#712:/);
    assert.equal(stagingStranded(h.dir).stranded, false);
    assert.equal(landedIssueNumbers(h.dir).has(712), false);
    assert.equal(r.exitCode, 0, err);
    assert.equal(gh.creates.length, 1, "the merge-blocked bug is filed once and the park re-uses it");
    assert.ok(issues.find((i) => i.number === 400).body.includes(`afk:parked ref=${PARKED} ticket=712 kind=shape start=none tip=${parkedTip}`));
    assert.deepEqual(gh.edits.filter((e) => e.number === 712).map((e) => [e.addLabel, e.removeLabel]), [["ready-for-human", "ready-for-agent"]]);
    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /## Parked tickets\n\n- #712 — `afk\/parked\/712` at [0-9a-f]{7} — new tonight/);
  } finally {
    h.cleanup();
  }
});

test("#821 a refusal with zero failed repairs never parks", async () => {
  const state = { carriedFailures: 0, strand: { ticket: 712, startTip: null } };
  const errOut = { write() {} };
  assert.equal(await parkSpentStrand({ gh: null, root: "/nonexistent", state, sync: { kind: "shape" }, failures: 0, file: null, errOut }), null);
});

test("#712 a stacked prior ticket on the strand blocks the park — never parked under another ticket's name", async () => {
  const h = seeded();
  try {
    const gh = fakeGh({ issues: [{ number: 712, title: "hot" }] });
    const both = () => { h.commitStagingAt("src/prior.mjs", "#700: prior", "export {};\n"); ticketWork(h)(); };
    const run = fakeRun(h, [both, () => h.commitStagingAt(HOT, "#712: repair attempt", "export const a = 2;\n"), () => h.commitStagingAt(HOT, "#712: repair attempt 2", "export const a = 3;\n")]);
    const { err } = await runQ(h, { gh, run, shapeGate: hotShape });
    assert.deepEqual(parkedBranches(h.dir), [], err);
    assert.notEqual(h.rev(BRANCH), null);
  } finally {
    h.cleanup();
  }
});

test("#712 a host-environmental refusal stops the night with the cause named and the tickets untouched", async () => {
  const h = seeded();
  try {
    const gh = fakeGh({ issues: [{ number: 712, title: "hot" }, { number: 713, title: "never reached" }] });
    const run = fakeRun(h, [() => { ticketWork(h)(); writeFileSync(join(h.dir, ".gitignore"), "dirty\n"); }]);
    const { r, out } = await runQ(h, { gh, run });
    assert.equal(r.exitCode, 1);
    assert.match(out, /stop: sync refused \((?:plumbing|unknown|preflight|capability)\) — a host-environmental refusal/);
    assert.equal(gh.edits.filter((e) => e.number === 712 || e.number === 713).length, 0);
    assert.deepEqual(parkedBranches(h.dir), []);
    assert.ok(readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8").includes("# AFK night report"));
  } finally {
    h.cleanup();
  }
});

test("#712 night.md lists a carried parked ref as carried", async () => {
  const h = seeded();
  try {
    h.commitStagingAt(HOT, "#712: hot", "export {};\n");
    h.git(["branch", PARKED, BRANCH]);
    h.git(["branch", "-D", BRANCH]);
    const gh = fakeGh({ issues: [] });
    await runQ(h, { gh, run: fakeRun(h, [null]) });
    const report = readFileSync(join(h.dir, ".sandcastle", "outbox", "night.md"), "utf8");
    assert.match(report, /- #712 — `afk\/parked\/712` at [0-9a-f]{7} — carried/);
  } finally {
    h.cleanup();
  }
});
