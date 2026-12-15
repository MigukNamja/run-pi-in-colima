/**
 * The imagebuild family's pure-query sibling: image_tag_from_runner's
 * imageName extraction (an empty tag is the caller's death) and
 * image_up_to_date's freshness verdict — fresh only when the image exists
 * AND the hash file matches, including the launchers' if/&& idiom under
 * set -e.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runImagebuildCase, calls } from "./imagebuild-helpers.mjs";

test("image_tag_from_runner extracts the pinned imageName", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(
      join(dir, "runner.mts"),
      'const sandbox = await docker({ imageName: "sandcastle:myrepo", mounts: [] });\n',
    );
    const r = runImagebuildCase(dir, 'image_tag_from_runner runner.mts');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "sandcastle:myrepo");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_tag_from_runner prints nothing when the runner pins no imageName (caller dies on empty)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "runner.mts"), 'const x = await docker({ mounts: [] });\n');
    const r = runImagebuildCase(dir, 'IMG="$(image_tag_from_runner runner.mts)"; echo "got:[$IMG]"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /got:\[\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_up_to_date: fresh only when image exists AND hash file matches", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "hashf"), "abc123\n");
    let r = runImagebuildCase(dir, 'if image_up_to_date myimg hashf abc123; then echo FRESH; else echo STALE; fi');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /FRESH/);
    r = runImagebuildCase(dir, 'if image_up_to_date myimg hashf deadbeef; then echo FRESH; else echo STALE; fi');
    assert.match(r.stdout, /STALE/);
    r = runImagebuildCase(dir, 'if image_up_to_date myimg nohashf abc123; then echo FRESH; else echo STALE; fi');
    assert.match(r.stdout, /STALE/);
    r = runImagebuildCase(dir, 'if image_up_to_date myimg hashf abc123; then echo FRESH; else echo STALE; fi', { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.match(r.stdout, /STALE/);
    assert.equal(calls(dir, "docker.log").length, 4, "each freshness check must inspect the image exactly once");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_up_to_date works in the launchers' if/&& idiom under set -e", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "hashf"), "abc123\n");
    const script = 'REBUILD=0; if [[ $REBUILD -eq 0 ]] && image_up_to_date myimg hashf deadbeef; then echo FRESH; else echo STALE; fi; echo "survived set -e"';
    const r = runImagebuildCase(dir, script);
    assert.equal(r.status, 0, "a STALE verdict must not kill the launcher under set -e");
    assert.match(r.stdout, /STALE/);
    assert.match(r.stdout, /survived set -e/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
