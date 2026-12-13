import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHunks, blockInScope } from "../../../.github/scripts/assertions-gate.mjs";

test("a whole-file removal is a +0,0 hunk and parses instead of aborting the scan", () => {
  const diff = [
    "diff --git a/gone.test.mjs b/gone.test.mjs",
    "--- a/gone.test.mjs",
    "+++ /dev/null",
    "@@ -1,22 +0,0 @@",
    "-  const x = 1;",
  ].join("\n");
  const file = parseHunks(diff).get("gone.test.mjs");
  assert(Array.isArray(file?.hunks), `a +0,0 header yielded ${typeof file}, so the scan aborts on a deletion the diff plainly describes`);
  assert.equal(file.deleted, true, "git names the removed file /dev/null, which is what tells the scan to skip it");
  assert.deepEqual(file.hunks, [{ c: 0, d: 0 }], "git names a removed range with a zero start and a zero count");
});

test("a deletion-only hunk anchors at +c and puts the head file's blocks where they belong", () => {
  assert.equal(blockInScope({ startLine: 1, endLine: 7 }, [{ c: 0, d: 0 }]), false, "a removed line holds no position in the file at head, so it puts no block in scope");
  assert.equal(blockInScope({ startLine: 4, endLine: 6 }, [{ c: 4, d: 0 }]), true, "a +4,0 hunk still anchors on line 4, the case #648 already pinned");
  assert.equal(blockInScope({ startLine: 9, endLine: 9 }, [{ c: 4, d: 0 }]), false, "and a block elsewhere in the file is untouched by it");
});

test("a start of zero that carries lines is still refused, because the scanner cannot read it", () => {
  const carried = ["diff --git a/x.test.mjs b/x.test.mjs", "--- a/x.test.mjs", "+++ b/x.test.mjs", "@@ -1,3 +0,5 @@", "-  const x = 1;"].join("\n");
  const negative = ["diff --git a/x.test.mjs b/x.test.mjs", "--- a/x.test.mjs", "+++ b/x.test.mjs", "@@ -1,-2 +3,4 @@", "-  const x = 1;"].join("\n");
  assert.throws(() => parseHunks(carried), /hunk header/, "only a zero count means deletion; a zero start with lines is a header this scanner cannot make sense of");
  assert.throws(() => parseHunks(negative), /hunk header/, "a negative count is not a range");
});