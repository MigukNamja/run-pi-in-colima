import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { mergeBlockedLabel } from "../../src/afksync.mjs";
import { GOLDEN_PIN, pinRegex } from "../../../harness/lib/humanonlypins.mjs";
import { BRANCH, makeAfksyncrunnerFixture, runSync, greenGate, noCaptureGate, darkGate } from "./afksyncrunner-kit.mjs";

test("#651 a staging diff touching a human-only image path refuses at the boundary: kind capability, the path and the ruling named, zero refs moved", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    const mainTip = h.rev("main");
    h.git(["checkout", "-q", "-B", BRANCH]);
    h.sh(`mkdir -p ${dirname(GOLDEN_PIN)}`);
    writeFileSync(join(h.dir, GOLDEN_PIN), "// a session's rewrite of a pin that freezes the image templates\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "#651: rewrite the image golden"]);
    const stagingTip = h.rev(BRANCH);
    h.git(["checkout", "-q", "main"]);
    const { r, stderr } = await runSync(h, { env: { AFK_HUMAN_ONLY: "1" } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability", `stderr: ${stderr}`);
    assert.equal(r.deleted, false);
    assert.equal(h.rev("main"), mainTip, "main must not move");
    assert.equal(h.rev(BRANCH), stagingTip, "the staging branch keeps the commits");
    assert.match(stderr, /human-only image path set \(the image is human-authored\)/);
    assert.match(stderr, pinRegex(GOLDEN_PIN), "the touched path is named");
    assert.match(stderr, /ready-for-human/, "capability routes ready-for-human (#570) — the repair is the human's, never a session's");
    assert.match(stderr, /Dockerfile\*\.tpl and bin\/lib\/image\/imagebuild\.sh/, "the captured output cites the ruling");
    assert.match(stderr, /human-only-paths\.json/, "the captured output names the declared set");
  } finally {
    h.cleanup();
  }
});

test("#651 the same landing with no human-only path in its diff passes the default image-ownership gate", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
  } finally {
    h.cleanup();
  }
});

test("#654 a landing whose changed lines are all covered by the tree's own capture lands — the boundary prints one judged line", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.git(["checkout", "-q", "-B", BRANCH]);
    writeFileSync(join(h.dir, "mod.mjs"), "export const a = 1;\n");
    h.git(["add", "mod.mjs"]);
    h.git(["commit", "-q", "-m", "agent work"]);
    const tip = h.git(["rev-parse", "HEAD"]).stdout.trim();
    h.git(["checkout", "-q", "main"]);
    const { r, stderr } = await runSync(h, { suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.match(stderr, /coverage pass,/, `stderr: ${stderr}`);
    assert.equal(h.rev("main"), tip, "main fast-forwarded to the branch tip");
    const tree = h.git(["rev-parse", `${tip}^{tree}`]).stdout.trim();
    const rec = JSON.parse(readFileSync(join(h.dir, ".sandcastle", "logs", "coverage-capture", `${tree}.json`), "utf8"));
    assert.equal(rec.tree, tree, "the capture is keyed by the judged tree oid — the coverage gate can never score another tree's capture");
    assert.match(rec.testedAt, /^\d{4}-\d{2}-\d{2}T/, "the capture record is timestamped");
  } finally {
    h.cleanup();
  }
});

test("#654 a landing with no coverage basis refuses at the boundary — measured-only, kind coverage, routed ready-for-agent, zero refs moved", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.git(["checkout", "-q", "-B", BRANCH]);
    writeFileSync(join(h.dir, "mod.mjs"), "export const a = 1;\n");
    h.git(["add", "mod.mjs"]);
    h.git(["commit", "-q", "-m", "agent work"]);
    const tip = h.git(["rev-parse", "HEAD"]).stdout.trim();
    h.git(["checkout", "-q", "main"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: noCaptureGate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "coverage");
    assert.match(stderr, /measured-only/);
    assert.match(stderr, /refuses, never passes/);
    assert.equal(mergeBlockedLabel(r.kind), "ready-for-agent", "a coverage refusal routes the tree back to the agent, not to a human");
    assert.equal(h.rev("main"), mainBefore, "main was never touched");
    assert.equal(h.rev(BRANCH), tip, "the staging branch kept every commit");
  } finally {
    h.cleanup();
  }
});

test("#654 a planted uncovered changed line refuses at the boundary, naming the scorer's path:line against the judged tree", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.git(["checkout", "-q", "-B", BRANCH]);
    writeFileSync(join(h.dir, "mod.mjs"), "export const a = 1;\nexport function never(n) {\n  return n;\n}\n");
    h.git(["add", "mod.mjs"]);
    h.git(["commit", "-q", "-m", "agent work"]);
    h.git(["checkout", "-q", "main"]);
    const mainBefore = h.rev("main");
    const { r, stderr } = await runSync(h, { suiteGate: darkGate });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "coverage");
    assert.match(stderr, /mod\.mjs:1/, "the scorer's uncovered path:line list reaches the boundary's relay");
    assert.match(stderr, /mod\.mjs:2/);
    assert.doesNotMatch(stderr, /mod\.mjs:4/, "blank and brace-only lines are never candidates");
    assert.equal(h.rev("main"), mainBefore, "main was never touched");
  } finally {
    h.cleanup();
  }
});

test("#654 a coverage refusal is never silent: the run-end report tells the human where the capture and verdict logs live", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn("mod.mjs");
    const { r, stderr } = await runSync(h, { suiteGate: noCaptureGate });
    assert.equal(r.outcome, "refused");
    assert.match(stderr, /\.sandcastle\/logs\/coverage-capture/, "the refusal names the capture path");
    assert.match(stderr, /judged tree/, "the refusal names the tree oid it scored");
  } finally {
    h.cleanup();
  }
});
