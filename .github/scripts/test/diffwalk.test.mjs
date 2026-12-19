import { test } from "node:test";
import assert from "node:assert/strict";
import { addedLines } from "../paddinglib/scan.mjs";
import { parseHunks } from "../assertionslib/scan.mjs";
import { collectAddedRanges } from "../../../comment-gate/src/nocomments/git-diff.mjs";
import { classifyDiffLine } from "../../../comment-gate/src/nocomments/hunkwalk.mjs";
import { oldAddedLines, oldParseHunks, oldCollectAddedRanges } from "./diffwalk-oracles.mjs";

const CORPUS = [
  ["two files and hunks", `diff --git a/one.mjs b/one.mjs
index 1111111..2222222 100644
--- a/one.mjs
+++ b/one.mjs
@@ -1,2 +1,3 @@
 const a = 1;
+const b = 2;
 const c = 3;
diff --git a/two.mjs b/two.mjs
--- a/two.mjs
+++ b/two.mjs
@@ -10 +10,2 @@
-old
+new1
+new2
`],
  ["deleted file", `diff --git a/gone.mjs b/gone.mjs
deleted file mode 100644
--- a/gone.mjs
+++ /dev/null
@@ -1,2 +0,0 @@
-const x = 1;
`],
  ["renamed file", `diff --git a/old.mjs b/new.mjs
similarity index 90%
rename from old.mjs
rename to new.mjs
--- a/old.mjs
+++ b/new.mjs
@@ -1 +1 @@
-x
+y
`],
  ["header-shaped content lines", `diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ b/x.mjs
@@ -1 +1,3 @@
+++ x
+++ b/y
+tail
`],
  ["binary file", `diff --git a/bin.dat b/bin.dat
index 1111111..2222222 100644
Binary files a/bin.dat and b/bin.dat differ
`],
  ["mode-only change", `diff --git a/x.mjs b/x.mjs
old mode 100644
new mode 100755
`],
  ["no newline at end of file", String.raw`diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ b/x.mjs
@@ -1 +1 @@
+added
\ No newline at end of file
`],
  ["C-quoted path", String.raw`diff --git "a/\303\251t\303\240.mjs" "b/\303\251t\303\240.mjs"
--- "a/\303\251t\303\240.mjs"
+++ "b/\303\251t\303\240.mjs"
@@ -0,0 +1,2 @@
+assert.equal(1, 1);
+assert.equal(2, 2);
`],
  ["TAB-padded path", "diff --git a/x.mjs b/x.mjs\n--- a/x.mjs\n+++ b/x.mjs\t\n@@ -0,0 +1 @@\n+line\n"],
  ["unparsable hunk header", `diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ b/x.mjs
@@ -1 +garbage @@
+x
`],
  ["orphan hunk before any file header", `@@ -1 +1 @@
+x
diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ b/x.mjs
@@ -2 +2 @@
+y
`],
  ["zero-start hunk carrying lines", `diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ b/x.mjs
@@ -0,1 +0,1 @@
+x
`],
  ["new file over /dev/null", `diff --git a/new.mjs b/new.mjs
new file mode 100644
--- /dev/null
+++ b/new.mjs
@@ -0,0 +1,2 @@
+first
+second
`],
  ["hunk over zero lines", `diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ b/x.mjs
@@ -3,0 +3,0 @@
-removed
`],
  ["empty diff", ""],
  ["empty b-side path", `diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ b/
@@ -1 +1 @@
+x
`],
  ["quote that never closes", `diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ "b/unclosed
@@ -1 +1 @@
+x
`],
  ["two hunks out of order", `diff --git a/x.mjs b/x.mjs
--- a/x.mjs
+++ b/x.mjs
@@ -20,1 +20,2 @@
 ctx
+a
@@ -5,1 +5,2 @@
 ctx
+b
`],
];

const byPath = (a, b) => (a[0] < b[0] ? -1 : 1);

function shape(kind, result) {
  if (kind === "padding") return [...result].sort(byPath).map(([p, lines]) => [p, [...lines].sort((x, y) => x - y)]);
  if (kind === "assertions") return [...result].sort(byPath).map(([p, f]) => [p, { path: f.path, deleted: f.deleted, hunks: f.hunks }]);
  return [...result].sort(byPath);
}

function outcome(kind, fn, diff) {
  try {
    return { ok: true, value: shape(kind, fn(diff)) };
  } catch (e) {
    return { ok: false, name: e.name, message: e.message };
  }
}

const entry = (name) => CORPUS.find(([n]) => n === name)[1];

test("the consolidated walkers match the frozen pre-change walkers over the whole corpus", () => {
  for (const [name, diff] of CORPUS) {
    assert.deepEqual(outcome("padding", addedLines, diff), outcome("padding", oldAddedLines, diff), `padding diverged on ${name}`);
    assert.deepEqual(outcome("assertions", parseHunks, diff), outcome("assertions", oldParseHunks, diff), `assertions diverged on ${name}`);
    assert.deepEqual(outcome("ranges", collectAddedRanges, diff), outcome("ranges", oldCollectAddedRanges, diff), `comment-gate diverged on ${name}`);
  }
});

test("the corpus pins the #2146 decodings, the deletion readings and both refusals in the absolute", () => {
  assert.deepEqual(shape("padding", addedLines(entry("C-quoted path"))), [["étà.mjs", [1, 2]]]);
  assert.deepEqual(shape("padding", addedLines(entry("TAB-padded path"))), [["x.mjs", [1]]]);
  assert.deepEqual(shape("assertions", parseHunks(entry("deleted file"))), [["gone.mjs", { path: "gone.mjs", deleted: true, hunks: [{ c: 0, d: 0 }] }]]);
  assert.deepEqual(shape("ranges", collectAddedRanges(entry("hunk over zero lines"))), [["x.mjs", []]]);
  assert.throws(() => parseHunks(entry("unparsable hunk header")), /unparsable hunk header/);
  assert.throws(() => collectAddedRanges(entry("orphan hunk before any file header")), /added-line hunk\(s\) landed under no readable/);
});

test("classifyDiffLine reads the file header, the dev-null header and the named side headers", () => {
  assert.deepEqual(classifyDiffLine("diff --git a/x b/x"), { kind: "file" });
  assert.deepEqual(classifyDiffLine("+++ /dev/null"), { kind: "dev-null" });
  assert.deepEqual(classifyDiffLine("+++ b/x.mjs"), { kind: "b-header", path: "x.mjs" });
  assert.deepEqual(classifyDiffLine("--- a/x.mjs"), { kind: "a-header", path: "x.mjs" });
  assert.deepEqual(classifyDiffLine("rename to x.mjs"), { kind: "rename-to", path: "x.mjs" });
});

test("classifyDiffLine reads hunk headers, the bad-hunk shape and the added line", () => {
  assert.deepEqual(classifyDiffLine("@@ -1,2 +3,4 @@"), { kind: "hunk", start: 3, count: 4 });
  assert.deepEqual(classifyDiffLine("@@ -1 +3 @@"), { kind: "hunk", start: 3, count: 1 });
  assert.deepEqual(classifyDiffLine("@@ garbage"), { kind: "bad-hunk" });
  assert.deepEqual(classifyDiffLine("+added"), { kind: "plus" });
});

test("classifyDiffLine answers null for the lines no gate reads", () => {
  assert.equal(classifyDiffLine(" context"), null);
  assert.equal(classifyDiffLine("-removed"), null);
  assert.equal(classifyDiffLine("index 111..222 100644"), null);
});
