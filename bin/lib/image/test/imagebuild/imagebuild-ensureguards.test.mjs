/**
 * The imagebuild family's image_ensure failure sibling: no state may be
 * committed past a failed smoke battery or unknown IMAGE_SMOKE name, a
 * cached-layer replay dies with the --rebuild remedy, a hash-compute
 * failure dies before touching docker, and an empty pi-state skips the
 * manifest machinery (#283).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runImagebuildCase, dockerCalls, npxCalls, ensureFixture } from "./imagebuild-helpers.mjs";

test("#283 image_ensure: the forced rebuild dies when the image ID is unchanged (cached-layer replay)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    writeFileSync(join(dir, "hashf"), "stale\n");
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const idfile = join(dir, "ids");
    writeFileSync(idfile, "sha256:same\nsha256:seed\nsha256:same\n");
    const r = runImagebuildCase(dir, 'image_ensure img df epi hashf pistate 1', { extraEnv: { DOCKER_INSPECT_IDFILE: idfile } });
    assert.equal(r.status, 1, "the cache-defeat failure must be the exit");
    assert.match(r.stderr, /--rebuild replays cached layers/);
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), "stale\n", "no state may be committed on a failed forced rebuild");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: a failed smoke battery blocks the hash/state commit — the next run retries", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    const r = runImagebuildCase(dir, [
      'smoke_fail() { printf \'battery failed for %s\\n\' "$1" >&2; return 1; }',
      'IMAGE_SMOKE=smoke_fail image_ensure img df epi hashf pistate 0',
    ].join("\n"));
    assert.equal(r.status, 1, "the battery's failure must be the exit");
    assert.match(r.stderr, /battery failed for img/);
    assert.equal(npxCalls(dir).length, 1, "the build itself happened");
    assert.ok(!existsSync(join(dir, "hashf")), "no hash may be written past a failed smoke battery");
    assert.ok(!existsSync(join(dir, "pistate")), "no pi-state may be written past a failed smoke battery");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: an unknown IMAGE_SMOKE battery is an error, not a silent skip", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    const r = runImagebuildCase(dir, 'IMAGE_SMOKE=smoke_missing image_ensure img df epi hashf pistate 0');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /IMAGE_SMOKE names no smoke battery: smoke_missing/);
    assert.ok(!existsSync(join(dir, "hashf")), "no state may be committed past a refused battery");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: no IMAGE_SMOKE runs no battery; empty pi-state skips the manifest machinery", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    const r = runImagebuildCase(dir, 'image_ensure img df "" hashf "" 0');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(npxCalls(dir), ["npx --offline --no @ai-hero/sandcastle docker build-image --dockerfile df --image-name img"], "no hash file yet -> build");
    assert.match(r.stdout, /wrote hashf \(next run skips the build\)\./, "no pi-state machinery runs when pi-state is empty");
    assert.ok(!existsSync(join(dir, "pistate")), "an empty pi-state must write no manifest file");
    const r2 = runImagebuildCase(dir, 'image_ensure img df "" hashf "" 0');
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /is up to date — skipping build/);
    assert.equal(npxCalls(dir).length, 1, "the second run must skip on the committed hash alone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: a hash-compute failure dies loudly before touching docker", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    const r = runImagebuildCase(dir, 'image_ensure img missing-df "" hashf "" 0');
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /image hash compute failed/);
    assert.deepEqual(dockerCalls(dir), [], "no docker call may precede the hash");
    assert.deepEqual(npxCalls(dir), [], "no build may precede the hash");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
