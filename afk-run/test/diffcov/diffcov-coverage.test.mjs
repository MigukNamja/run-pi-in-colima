import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SRC, V8TOLCOV, diffcovFixture, commitBranch, lcov } from "./diffcov-fixture.mjs";

const { scoreDiffCoverage, addedLinesByFile } = await import(join(SRC, "diffcov.mjs"));
const { readLcovBasis } = await import(join(SRC, "diffcovjudge.mjs"));

test("#654 the diff's added lines are the judged set: addedLinesByFile resolves hunk numbering over a whole-file add", () => {
  const h = diffcovFixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    writeFileSync(join(h.dir, "mod.mjs"), "one\ntwo\nthree\nfour\nfive\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "landing"]);
    const tree = h.git(["rev-parse", "afk/staging^{tree}"]).trim();
    const added = addedLinesByFile({ root: h.dir, base: "main", head: tree });
    assert.deepEqual([...added.keys()], ["mod.mjs"]);
    assert.deepEqual([...added.get("mod.mjs")], [1, 2, 3, 4, 5], "a whole-file add numbers every line from 1");
  } finally {
    h.cleanup();
  }
});

test("#654 a planted uncovered changed line refuses, naming path:line against a REAL V8 capture produced by harness/lib/v8tolcov.mjs", () => {
  const h = diffcovFixture();
  try {
    const v8dir = join(h.dir, "v8out");
    const covdir = join(h.dir, "covout");
    const innerEnv = { ...process.env, NODE_V8_COVERAGE: v8dir };
    delete innerEnv.NODE_TEST_CONTEXT;
    writeFileSync(join(h.dir, "mod.mjs"), "export function covered(n) {\n  return n + 1;\n}\n");
    writeFileSync(
      join(h.dir, "mod.test.mjs"),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { covered } from './mod.mjs';\ntest('covered', () => { assert.equal(covered(1), 2); });\n",
    );
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "measured"]);
    const r = spawnSync(process.execPath, ["--test", "mod.test.mjs"], {
      cwd: h.dir,
      encoding: "utf8",
      env: innerEnv,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(existsSync(v8dir), "the V8 dump exists after the run");
    mkdirSync(covdir, { recursive: true });
    const conv = spawnSync(process.execPath, [V8TOLCOV, "--v8", v8dir, "--out", covdir, "--root", h.dir], { encoding: "utf8" });
    assert.equal(conv.status, 0, conv.stderr);
    const lcovPath = join(covdir, "js-lcov.info");
    assert.ok(existsSync(lcovPath), "the converter wrote the capture");
    const tree = commitBranch(h, "mod.mjs", "export function covered(n) {\n  return n + 1;\n}\n\nexport function uncovered(n) {\n  return n + 2;\n}\n");
    h.git(["checkout", "-q", "main"]);
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "coverage");
    assert.deepEqual(v.lines, ["mod.mjs:5", "mod.mjs:6"], "the landing's never-executed lines are named as path:line (line texts read from the judged tree, not the worktree)");
    assert.match(v.repair, /#640/);
    assert.match(v.repair, /never executed under the suite's capture/);
    assert.match(v.repair, /committed to afk\/staging/);
  } finally {
    h.cleanup();
  }
});

test("#654 the same capture with every measured candidate covered passes, and blank/brace-only added lines are never judged (DA 0 on a `}` line is fine)", () => {
  const h = diffcovFixture();
  try {
    const tree = commitBranch(h, "mod2.mjs", ["export function twice(n) {", "  return n * 2;", "}", "", "{"].join("\n"));
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod2.mjs", [[1, 1], [2, 1], [3, 0], [5, 0]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.deepEqual(v.judged, { files: 1, lines: 2 }, "only lines 1 and 2 are candidates — '}', blank and '{' carve out");
    assert.equal(v.skipped.nonCandidates, 3);
    assert.match(v.detail, /every added line measured covered/);
  } finally {
    h.cleanup();
  }
});

test("#654 a missing or unreadable capture refuses unmeasured, never passes — by function and through the CLI (exit 1, JSON verdict)", () => {
  const h = diffcovFixture();
  try {
    const tree = commitBranch(h, "mod3.mjs", "export const a = 1;\n");
    h.git(["checkout", "-q", "main"]);
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath: join(h.dir, "nope", "js-lcov.info") });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "unmeasured");
    assert.equal(v.missingCapture, true);
    assert.match(v.repair, /measured-only/);
    assert.match(v.repair, /never passes/);
    const cli = spawnSync(
      process.execPath,
      [join(SRC, "diffcov.mjs"), "--root", h.dir, "--base", "main", "--head", tree, "--lcov", "nope/js-lcov.info", "--json", join(h.dir, "verdict.json")],
      { encoding: "utf8" },
    );
    assert.equal(cli.status, 1, "the CLI exits 1 on a refusal");
    const verdict = JSON.parse(readFileSync(join(h.dir, "verdict.json"), "utf8"));
    assert.equal(verdict.verdict, "refuse");
    assert.equal(verdict.kind, "unmeasured");
  } finally {
    h.cleanup();
  }
});

test("#654 an empty or DA-less lcov record is no measured basis: the in-scope file refuses unmeasured, naming it", () => {
  const h = diffcovFixture();
  try {
    const tree = commitBranch(h, "mod4.mjs", "export const b = 2;\n");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod4.mjs", []]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "unmeasured");
    assert.deepEqual(v.unmeasuredFiles, ["mod4.mjs"]);
    assert.deepEqual(v.lines, []);
    assert.match(v.repair, /no measured basis/);
  } finally {
    h.cleanup();
  }
});

test("#654 a deleted .mjs mints no candidate lines: the deletion's hunk carries no +++ path", () => {
  const h = diffcovFixture();
  try {
    h.git(["checkout", "-q", "main"]);
    writeFileSync(join(h.dir, "gone.mjs"), "export const a = 1;\nexport const b = 2;\n");
    h.git(["add", "gone.mjs"]);
    h.git(["commit", "-q", "-m", "tracked"]);
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    h.git(["rm", "-q", "gone.mjs"]);
    h.git(["commit", "-q", "-m", "delete it"]);
    const tree = h.git(["rev-parse", "afk/staging^{tree}"]).trim();
    const added = addedLinesByFile({ root: h.dir, base: "main", head: tree });
    assert.equal(added.size, 0, "a deletion's @@ header has no +++ path — no candidate lines are minted");
  } finally {
    h.cleanup();
  }
});

test("#2174 readLcovBasis refuses a capture that resolves outside the capture root", () => {
  const h = diffcovFixture();
  try {
    const captureRoot = join(h.dir, "nested");
    mkdirSync(captureRoot);
    const lcovPath = join(h.dir, "outside.info");
    writeFileSync(lcovPath, lcov([["mod.mjs", [[1, 1]]]]));
    const basis = readLcovBasis(captureRoot, lcovPath);
    assert.equal(basis.readable, false);
    assert.equal(basis.da.size, 0);
  } finally {
    h.cleanup();
  }
});
