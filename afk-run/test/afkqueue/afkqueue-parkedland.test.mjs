/**
 * Seam: landing a parked branch (#710) goes through the boundary against CURRENT main — the whole-tree suite, the
 * shape gate and the coverage judgment re-run on the merged tree, a refusal is reported on the parked bug and never
 * resolved, and the ticket closes only on the landing's `#<n>:` subject.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { GOLDEN_PIN } from "../../../harness/lib/humanonlypins.mjs";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { BRANCH, ROOT, fixture, collector, fakeGh, greenGate, greenShapeGate, greenDeepGate } from "./afkqueue-helpers.mjs";
import { parkStrand, unlandedParked } from "../../src/afkparked.mjs";
import { landParkedBranch } from "../../src/afkqueue.mjs";

const PARKED = "afk/parked/710";
const seeded = () => {
  const h = fixture();
  h.git(["add", ".gitignore"]);
  h.git(["commit", "-q", "-m", "track the ignore file"]);
  return h;
};

test("#710 a parked landing after main moved re-runs suite, shape and coverage on the merged tree and closes the ticket on the landing", async () => {
  const h = seeded();
  try {
    h.commitStagingAt("src/parked.mjs", "#710: parked work", "export const p = 1;\n");
    assert.equal(parkStrand({ root: h.dir, ticket: 710, kind: "capability" }).parked, true);
    h.commitMain("#711: main moved");
    const marks = join(h.dir, ".sandcastle", "marks.txt");
    const suiteGate = { ...greenGate, testArgv: ["sh", "-c", `echo suite >> ${marks}`] };
    const shapeGate = { argv: ["sh", "-c", `echo shape >> ${marks}`], timeoutSecs: 5 };
    const gh = fakeGh({ issues: [{ number: 710, title: "parked", labels: ["ready-for-human"] }] });
    const outC = collector();
    const res = await landParkedBranch({ repoRoot: h.dir, ticket: 710, gh, out: outC.stream, errOut: outC.stream, suiteGate, shapeGate, deepGate: greenDeepGate });
    assert.equal(res.outcome, "synced");
    assert.notEqual(res.via, "ff", "main had moved, so the parked tip is re-based or merged through the gates, never fast-forwarded blind");
    const ran = readFileSync(marks, "utf8");
    assert.match(ran, /suite/);
    assert.match(ran, /shape/);
    assert.match(outC.text(), /coverage pass,/);
    assert.equal(h.rev(PARKED), null, "the landing deletes the parked ref");
    assert.match(h.git(["log", "--format=%s", "main"]), /#710: parked work/);
    assert.deepEqual(gh.closes.map((c) => c.number), [710]);
  } finally {
    h.cleanup();
  }
});

test("#821 a rebase landing leaves the old parked tip a non-ancestor, yet the basket is deleted and reads as landed", async () => {
  const h = seeded();
  try {
    h.commitStagingAt("src/parked.mjs", "#710: parked work", "export const p = 1;\n");
    const oldTip = h.rev(BRANCH);
    assert.equal(parkStrand({ root: h.dir, ticket: 710, kind: "capability" }).parked, true);
    h.commitMain("#711: main moved");
    assert.equal(unlandedParked(h.dir).length, 1, "before landing the basket is unlanded");
    const gh = fakeGh({ issues: [{ number: 710, title: "parked", labels: ["ready-for-human"] }] });
    const outC = collector();
    const res = await landParkedBranch({ repoRoot: h.dir, ticket: 710, gh, out: outC.stream, errOut: outC.stream, suiteGate: greenGate, shapeGate: greenShapeGate, deepGate: greenDeepGate });
    assert.equal(res.outcome, "synced");
    assert.equal(res.via, "rebase");
    assert.notEqual(spawnSync("git", ["merge-base", "--is-ancestor", oldTip, "HEAD"], { cwd: h.dir }).status, 0, "the rebase rewrote the commit, so the old tip is not in main");
    assert.equal(h.rev(PARKED), null, "the landing deleted the ref itself");
    assert.deepEqual(unlandedParked(h.dir), []);
    assert.match(h.git(["log", "--format=%s", "main"]), /#710: parked work/);
  } finally {
    h.cleanup();
  }
});

test("#710 a refused parked landing is reported on the parked bug and the branch stays untouched", async () => {
  const h = seeded();
  try {
    const gh = fakeGh({ issues: [{ number: 710, title: "pin" }] });
    h.commitStagingAt(GOLDEN_PIN, "#710: pin", "pin\n");
    h.commitStagingAt("shared.txt", "#710: shared", "parked\n");
    const tip = h.rev(BRANCH);
    assert.equal(parkStrand({ root: h.dir, ticket: 710, kind: "capability" }).parked, true);
    h.commitFixed("main", "#711: main edits shared", "main\n");
    const base = h.rev("main");
    await gh(["issue", "create", "--title", "AFK cannot merge afk/staging to main — capability", "--body", `<!-- afk:merge-blocked tip=${tip} -->\nafk:parked`, "--label", "ready-for-human"]);
    const outC = collector();
    const res = await landParkedBranch({ repoRoot: h.dir, ticket: 710, gh, out: outC.stream, errOut: outC.stream, suiteGate: greenGate, shapeGate: greenShapeGate, deepGate: greenDeepGate });
    assert.equal(res.outcome, "refused");
    assert.equal(h.rev("main"), base, "nothing merged");
    assert.equal(h.rev(PARKED), tip);
    assert.match(gh.comments[0].body, /parked landing of afk\/parked\/710 was refused against current main/);
  } finally {
    h.cleanup();
  }
});

test("#710 landing a ticket that was never parked reports absent, and the CLI exits 1", async () => {
  const h = seeded();
  try {
    const res = await landParkedBranch({ repoRoot: h.dir, ticket: 999, gh: fakeGh() });
    assert.equal(res.outcome, "absent");
    const cli = spawnSync("node", [join(ROOT, "afk-run", "src", "afkparked.mjs"), "land", "999"], { cwd: h.dir, encoding: "utf8" });
    assert.equal(cli.status, 1);
    assert.equal(existsSync(join(h.dir, ".sandcastle", "afk.parked.json")), false);
  } finally {
    h.cleanup();
  }
});
