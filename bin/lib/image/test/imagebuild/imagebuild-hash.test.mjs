/**
 * The imagebuild family's hash-contract sibling: the GOLDEN sha256 formula
 * and its sha256sum fallback (a drift would force every user's images to
 * rebuild), the loud no-input refusal, #153's launch-side-state boundary
 * (the pi-state files are never a hash or image input) and the hash write.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { inputs, runImagebuildCase, MODULES } from "./imagebuild-helpers.mjs";

test("GOLDEN: image_hash_compute == sha256 over the byte-concatenation of its inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    inputs(dir);
    const r = runImagebuildCase(dir, 'image_hash_compute a.txt b.txt');
    assert.equal(r.status, 0, r.stderr);
    const expected = createHash("sha256").update("alpha payload\n").update("beta payload\n").digest("hex");
    assert.equal(r.stdout.trim(), expected, "hash formula drifted — this would force every user's images to rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GOLDEN: the sha256sum fallback (no shasum on PATH) hashes identically", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    inputs(dir);
    const r = runImagebuildCase(dir, 'image_hash_compute a.txt b.txt', { withShasum: false });
    assert.equal(r.status, 0, r.stderr);
    const expected = createHash("sha256").update("alpha payload\n").update("beta payload\n").digest("hex");
    assert.equal(r.stdout.trim(), expected, "fallback tool must produce the same digest (same byte stream)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_hash_compute with no inputs fails loudly instead of hashing stdin", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, 'image_hash_compute || echo "failed as expected"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /failed as expected/);
    assert.match(r.stderr, /at least one input file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#153: the pi-state files are launch-side state — never a hash input, never an image input", () => {
  const buildSrc = readFileSync(MODULES[0], "utf8");
  const computeBody = buildSrc.slice(buildSrc.indexOf("image_hash_compute()"), buildSrc.indexOf("image_up_to_date()"));
  assert.ok(!computeBody.includes("pi-state"), "the hash formula must not cover the pi-state files (the hash keeps matching what older provisions hashed)");
  for (const [f, lines] of [
    [".dockerignore", [".sandcastle/.pi-state", ".sandcastle/.pi-state-afk"]],
    [".sandcastle/.dockerignore", [".pi-state", ".pi-state-afk"]],
    [".sandcastle/.gitignore", [".pi-state", ".pi-state-afk"]],
  ]) {
    const have = readFileSync(f, "utf8").split("\n");
    for (const want of lines) {
      assert.ok(have.includes(want), `${f} must ignore ${want} (machine-local build state — regenerated, never a git/context object)`);
    }
  }
});

test("image_hash_write commits the hash on its own line", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, 'image_hash_write hashf abc123');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), "abc123\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
