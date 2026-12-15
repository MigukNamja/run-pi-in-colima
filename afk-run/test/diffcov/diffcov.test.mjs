import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, SRC, diffcovFixture, commitBranch, lcov } from "./diffcov-fixture.mjs";

const { scoreDiffCoverage, addedLinesByFile, isCandidateLine, parseLcovDA } = await import(join(SRC, "diffcov.mjs"));

test("#654 a candidate line is an added line that is neither blank nor brace-only (the rule's carve-outs, verbatim)", () => {
  assert.equal(isCandidateLine("export function f(n) { return n; }"), true);
  assert.equal(isCandidateLine("  return n + 1;"), true);
  assert.equal(isCandidateLine("} else {"), true, "a compound line has words — judged");
  assert.equal(isCandidateLine(""), false, "blank");
  assert.equal(isCandidateLine("   "), false, "whitespace-only");
  assert.equal(isCandidateLine("{"), false);
  assert.equal(isCandidateLine("}"), false);
  assert.equal(isCandidateLine("}}"), false);
  assert.equal(isCandidateLine("{ }"), false, "braces and whitespace only");
});

test("#654 the capture glob set has one definition: afksync's COVERAGE_CAPTURE_GLOBS is the coverage script's nine node globs, verbatim", async () => {
  const { COVERAGE_CAPTURE_GLOBS } = await import(join(SRC, "afksync.mjs"));
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const globs = [...pkg.scripts.coverage.matchAll(/"([^"]+\.test\.mjs)"/g)].map((m) => m[1]);
  assert.ok(globs.length >= 9, "the coverage script drives at least the nine service-folder node globs");
  assert.deepEqual(COVERAGE_CAPTURE_GLOBS, globs, "drift between the capture's globs and the coverage script unmeasures a domain — the pin fires");
});

test("#1653 a path under a real b/ directory keeps its name, so a prefix strip never errors a good diff", () => {
  const h = diffcovFixture();
  try {
    h.git(["checkout", "-q", "-B", "feat"]);
    mkdirSync(join(h.dir, "b"), { recursive: true });
    writeFileSync(join(h.dir, "b", "foo.mjs"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-qm", "add"]);
    const tree = h.git(["rev-parse", "HEAD"]).trim();
    const byFile = addedLinesByFile({ root: h.dir, base: "main", head: tree });
    assert.deepEqual([...byFile].map(([path, lines]) => [path, [...lines]]), [["b/foo.mjs", [1, 2, 3, 4]]]);
  } finally {
    h.cleanup();
  }
});

test("#654 the lcov parser keeps the last DA count per line and drops records with none", () => {
  const da = parseLcovDA(lcov([["a.mjs", [[1, 1], [1, 3], [2, 0]]]]));
  assert.equal(da.get("a.mjs").get(1), 3, "the last DA row wins");
  assert.equal(da.get("a.mjs").get(2), 0);
  const empty = parseLcovDA("TN:js\nSF:b.mjs\nLF:0\nLH:0\nend_of_record\n");
  assert.equal(empty.size, 0, "an SF block with no DA rows yields no entry — no measured basis");
});

test("#1653 the lcov SF prefix is stripped once, at the front, so a path that carries the tag itself keeps it", () => {
  const twice = parseLcovDA("SF:SF:deep.mjs\nDA:1,1\n");
  assert.deepEqual([...twice.keys()], ["SF:deep.mjs"], "one leading SF: goes, the path's own stays — a slice or a global replace would eat both");
  assert.equal(twice.get("SF:deep.mjs").get(1), 1, "the record under the kept name is measured");
  const padded = parseLcovDA("   SF:  pad.mjs  \nDA:2,0\n");
  assert.deepEqual([...padded.keys()], ["pad.mjs"], "the padded tag and path still resolve to the bare path");
  const later = parseLcovDA("xSF:late.mjs\nDA:1,1\n");
  assert.equal(later.size, 0, "a tag not at the front is not a record start — the anchored strip leaves it alone");
});

test("#663 a capture whose SF set does not resolve within the judged tree refuses unmeasured with a foreign-basis detail, never scored", () => {
  const h = diffcovFixture();
  try {
    const tree = commitBranch(h, "mod5.mjs", "export const c = 3;\n");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod5.mjs", [[1, 1]]], ["elsewhere/ghost.mjs", [[1, 1], [2, 1]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "unmeasured");
    assert.deepEqual(v.foreignPaths, ["elsewhere/ghost.mjs"], "the SF path the judged tree does not carry is named");
    assert.deepEqual(v.unmeasuredFiles, []);
    assert.match(v.detail, /foreign capture basis/);
    assert.match(v.repair, /not the judged tree's own/);
    assert.match(v.repair, /throwaway worktree with a scratch key, never at the host-tree root/, "the repair carries the #663 session guidance");
  } finally {
    h.cleanup();
  }
});

test("#663 a capture whose measured span exceeds the judged tree's own file refuses — the record measured different content", () => {
  const h = diffcovFixture();
  try {
    const tree = commitBranch(h, "mod6.mjs", "export const d = 4;\n");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod6.mjs", [[1, 1], [2, 1], [3, 1]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "refuse");
    assert.equal(v.kind, "unmeasured");
    assert.deepEqual(v.foreignPaths, [], "the path exists in the tree — only the span is foreign");
    assert.deepEqual(v.foreignContent, ["mod6.mjs (measured to line 3, the judged tree's file has 1)"]);
    assert.match(v.detail, /foreign capture basis/);
  } finally {
    h.cleanup();
  }
});

test("#663 a capture whose span fits the judged tree's file still scores — the key-verify never refuses a healthy record", () => {
  const h = diffcovFixture();
  try {
    const tree = commitBranch(h, "mod7.mjs", "export const e = 5;\nexport const f = 6;\n");
    h.git(["checkout", "-q", "main"]);
    const lcovPath = join(h.dir, "capture.info");
    writeFileSync(lcovPath, lcov([["mod7.mjs", [[1, 1], [2, 2]]]]));
    const v = scoreDiffCoverage({ root: h.dir, base: "main", head: tree, lcovPath });
    assert.equal(v.verdict, "pass", JSON.stringify(v));
    assert.equal(v.unmeasuredFiles.length, 0);
    assert.equal(v.lines.length, 0);
  } finally {
    h.cleanup();
  }
});
