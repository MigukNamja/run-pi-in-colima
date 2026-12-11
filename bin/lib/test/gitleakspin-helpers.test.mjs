/**
 * Seam: bin/lib/test/gitleakspin-helpers.test.mjs — removeTree's retry budget: the loop's bound
 * caps the retries, and the attempt after them is unconditional, so a zero budget still removes
 * the tree rather than returning with it on disk (#1658).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTree } from "./gitleakspin-helpers.mjs";

function seedTree() {
  const dir = mkdtempSync(join(tmpdir(), "gitleakspin-removetree-"));
  mkdirSync(join(dir, "nested"), { recursive: true });
  writeFileSync(join(dir, "nested", "leaf.txt"), "x");
  return dir;
}

test("#1658 removeTree: a zero retry budget still removes the tree", () => {
  const dir = seedTree();
  try {
    removeTree(dir, 0);
    assert.equal(existsSync(dir), false, "the attempt after the loop is unconditional, so a budget of 0 cannot skip it");
  } finally {
    removeTree(dir);
  }
});

test("#1658 removeTree: a path already gone resolves instead of throwing", () => {
  const dir = seedTree();
  removeTree(dir);
  assert.doesNotThrow(() => removeTree(dir), "force: true makes the second removal a no-op, which is what a suite's cleanup hits");
});