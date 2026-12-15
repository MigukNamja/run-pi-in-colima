import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SRC, diffcovFixture, commitBranch, lcov } from "./diffcov-fixture.mjs";

const { scoreDiffCoverage, twinMapFromTreeish } = await import(join(SRC, "diffcov.mjs"));

test("#654 a .sandcastle/ twin's added lines are judged at its source twin — the refusal names the source path:line", () => {
  const h = diffcovFixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    mkdirSync(join(h.dir, "herdr", "src"), { recursive: true });
    writeFileSync(join(h.dir, "herdr", "src", "foo.mjs"), "export const one = 1;\nexport const two = 2;\n");
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "foo.mjs"), "export const one = 1;\nexport const two = 2;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "landing"]);
    const tree = h.git(["rev-parse", "afk/staging^{tree}"]).trim();
    const twins = twinMapFromTreeish(h.dir, tree);
    assert.deepEqual([...twins.keys()], [".sandcastle/foo.mjs"], "the twin map comes from the judged tree");
    assert.equal(twins.get(".sandcastle/foo.mjs"), "herdr/src/foo.mjs", "unique basename maps to its source twin");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["herdr/src/foo.mjs", [[1, 1], [2, 1]]]]));
    let v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.equal(v.skipped.twinsRemapped, 2, "both added lines are remapped to the source twin and judged there");
    assert.deepEqual(v.judged, { files: 1, lines: 2 }, "the judged file is the source twin, not the twin path");
    writeFileSync(lcovPath, lcov([["herdr/src/foo.mjs", [[1, 1], [2, 0]]]]));
    v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "coverage");
    assert.deepEqual(v.lines, ["herdr/src/foo.mjs:2"], "the twin's added line is judged — and named — at the source twin");
  } finally {
    h.cleanup();
  }
});

test("#654 worktree mode (head null) reads line text from the worktree; an unreadable worktree file keeps its lines candidates", () => {
  const h = diffcovFixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    mkdirSync(join(h.dir, "herdr", "src"), { recursive: true });
    writeFileSync(join(h.dir, "herdr", "src", "src9.mjs"), "export const one = 1;\n");
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "src9.mjs"), "export const one = 1;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "tracked"]);
    const base = h.git(["rev-parse", "HEAD"]).trim();
    writeFileSync(join(h.dir, ".sandcastle", "src9.mjs"), "export const one = 1;\nexport const two = 2;\n");
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["herdr/src/src9.mjs", [[1, 1], [2, 1]]]]));
    let v = scoreDiffCoverage({ root: h.dir, base, head: null, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.equal(v.skipped.twinsRemapped, 1, "the twin's worktree line is judged at the source twin");
    writeFileSync(lcovPath, lcov([["herdr/src/src9.mjs", [[1, 1]]]]));
    rmSync(join(h.dir, "herdr", "src", "src9.mjs"));
    v = scoreDiffCoverage({ root: h.dir, base, head: null, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.deepEqual(v.lines, ["herdr/src/src9.mjs:2"], "the unreadable worktree file's added lines stay candidates and refuse");
  } finally {
    h.cleanup();
  }
});

test("#654 an orphan twin (no unique source basename) is out of scope, never unmeasured", () => {
  const h = diffcovFixture();
  try {
    h.git(["checkout", "-q", "-B", "afk/staging"]);
    mkdirSync(join(h.dir, ".sandcastle"), { recursive: true });
    writeFileSync(join(h.dir, ".sandcastle", "orphan.mjs"), "export const a = 1;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "landing"]);
    const tree = h.git(["rev-parse", "afk/staging^{tree}"]).trim();
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([[".sandcastle/orphan.mjs", [[1, 0]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.equal(v.skipped.outOfScope, 1, "the orphan twin's added line is out of the judged set");
    assert.equal(v.unmeasuredFiles.length, 0);
  } finally {
    h.cleanup();
  }
});
