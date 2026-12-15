import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pruneCoverageCapturesBestEffort, runCoverageGate, tryReadJsonFile } from "../../src/afksync.mjs";
import { BRANCH, makeAfksyncrunnerFixture, runSync, plantCapture, greenGate } from "./afksyncrunner-kit.mjs";
import { holdCeiling, nonRepoDir } from "../../../harness/lib/nonrepodir.mjs";

test("#654 an unresolvable base refuses before any scoring — the gate never scores a diff it cannot name", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const tree = h.git(["rev-parse", "HEAD^{tree}"]).stdout.trim();
    plantCapture(h, tree);
    holdCeiling(h.dir);
    renameSync(join(h.dir, ".git"), join(h.dir, ".git-away"));
    try {
      const refusal = await runCoverageGate({ root: h.dir, tree, gateKeys: null, gate: { timeoutSecs: 5 }, out: { write: () => {} } });
      assert.equal(refusal.kind, "coverage");
      assert.match(refusal.repair, /the base to diff the landing against does not resolve/);
    } finally {
      renameSync(join(h.dir, ".git-away"), join(h.dir, ".git"));
    }
  } finally {
    h.cleanup();
  }
});

test("#654 the capture directory keeps the four newest captures plus the judged tree's", () => {
  const dir = nonRepoDir("covprune-");
  try {
    const keepTree = "k".repeat(40);
    for (let i = 0; i < 7; i++) {
      const f = join(dir, `${String(i).padStart(40, "0")}.info`);
      writeFileSync(f, "");
      utimesSync(f, new Date(2026, 0, 1, 0, 0, i), new Date(2026, 0, 1, 0, 0, i));
    }
    const kept = join(dir, `${keepTree}.info`);
    writeFileSync(kept, "");
    pruneCoverageCapturesBestEffort(dir, keepTree);
    const left = readdirSync(dir).filter((f) => f.endsWith(".info")).sort();
    assert.equal(left.length, 4, `the four newest survive: ${left.join(", ")}`);
    assert.ok(left.includes(`${keepTree}.info`), "the judged tree's capture always survives");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#654 the prune removes each pruned capture's .json record beside its .info", () => {
  const dir = nonRepoDir("covprunejson-");
  try {
    const keepTree = "k".repeat(40);
    for (let i = 0; i < 5; i++) {
      const oid = String(i).padStart(40, "0");
      const when = new Date(2026, 0, 1, 0, 0, i);
      writeFileSync(join(dir, `${oid}.info`), "");
      writeFileSync(join(dir, `${oid}.json`), "{}");
      utimesSync(join(dir, `${oid}.info`), when, when);
    }
    writeFileSync(join(dir, `${keepTree}.info`), "");
    writeFileSync(join(dir, `${keepTree}.json`), "{}");
    pruneCoverageCapturesBestEffort(dir, keepTree);
    const left = readdirSync(dir).sort();
    const newest = [2, 3, 4].map((i) => String(i).padStart(40, "0"));
    const expected = newest.flatMap((oid) => [`${oid}.info`, `${oid}.json`]).concat([`${keepTree}.info`, `${keepTree}.json`]).sort();
    assert.deepEqual(left, expected, `the four newest trees plus the judged tree survive, each with its .json record: ${left.join(", ")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#654 pruning is best-effort: an unreadable capture directory is left alone", () => {
  const dir = nonRepoDir("covprune2-");
  try {
    const blocker = join(dir, "not-a-dir");
    writeFileSync(blocker, "x");
    assert.doesNotThrow(() => pruneCoverageCapturesBestEffort(blocker, "k"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#654 the verdict reader returns null on a missing or corrupt verdict file", () => {
  const dir = nonRepoDir("covread-");
  try {
    assert.equal(tryReadJsonFile(join(dir, "absent.json")), null);
    writeFileSync(join(dir, "bad.json"), "{not json");
    assert.equal(tryReadJsonFile(join(dir, "bad.json")), null);
    writeFileSync(join(dir, "ok.json"), '{"verdict":"pass"}');
    assert.deepEqual(tryReadJsonFile(join(dir, "ok.json")), { verdict: "pass" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#651 the image-ownership gate cannot decide without its inputs — a did-not-run is a refusal, never a skip", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, {
      imageOwnershipGate: { argv: ["node", "/nonexistent/humanonlygate.mjs", "check"], timeoutSecs: 5 },
    });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability");
    assert.match(stderr, /could not decide/);
    assert.match(stderr, /never a skip/);
    assert.ok(h.rev(BRANCH), "the staging branch must survive every refusal");
  } finally {
    h.cleanup();
  }
});

test("#651 an image-ownership gate that exits 0 without a checked verdict refuses — silence is not a pass", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    const { r, stderr } = await runSync(h, { imageOwnershipGate: { argv: ["true"], timeoutSecs: 5 } });
    assert.equal(r.outcome, "refused", `stderr: ${stderr}`);
    assert.equal(r.kind, "capability");
    assert.match(stderr, /no checked verdict/);
  } finally {
    h.cleanup();
  }
});

test("the reconcile path runs the shape gate exactly once — before the ff attempt, never again inside the gated reconcile", async () => {
  const h = makeAfksyncrunnerFixture();
  try {
    h.commitOn();
    writeFileSync(join(h.dir, "moved.txt"), "main moved\n");
    h.git(["add", "moved.txt"]);
    h.git(["commit", "-q", "-m", "human commit mid-run"]);
    writeFileSync(join(h.dir, "gate-count.txt"), "0");
    const gate = {
      argv: ["sh", "-c", "printf %s \"$(($(cat gate-count.txt) + 1))\" > gate-count.txt"],
      timeoutSecs: 5,
    };
    const { r, stderr } = await runSync(h, { shapeGate: gate, suiteGate: greenGate });
    assert.equal(r.outcome, "synced", `stderr: ${stderr}`);
    assert.equal(r.via, "rebase");
    assert.equal(readFileSync(join(h.dir, "gate-count.txt"), "utf8").trim(), "1", "one shape-gate run for a landing that crosses the ff attempt and the rebase");
  } finally {
    h.cleanup();
  }
});
