/**
 * The imagebuild family's image_ensure sibling: the build-if-needed
 * decision's live paths — a fresh image with matching hash and manifest
 * skips, a stale hash builds and commits state through the smoke battery,
 * an empty build dockerfile keeps the default .sandcastle/ context, and a
 * drifted manifest or REBUILD=1 forces the cache-defeating rebuild (#283).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runImagebuildCase, dockerCalls, npxCalls, ensureFixture, ensureHash, seedHash } from "./imagebuild-helpers.mjs";

test("#283 image_ensure: a fresh image with a matching hash and manifest skips the build and runs nothing but the freshness probe", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    seedHash(dir);
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const r = runImagebuildCase(dir, 'IMAGE_SMOKE= image_ensure img df epi hashf pistate 0');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /is up to date — skipping build/);
    assert.deepEqual(npxCalls(dir), [], "a fresh image must not rebuild");
    assert.deepEqual(dockerCalls(dir), ["docker image inspect img"], "exactly one freshness probe");
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), ensureHash(dir) + "\n");
    assert.equal(readFileSync(join(dir, "pistate"), "utf8"), "pi-core 1.2.3\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: a stale hash builds, runs the smoke battery, then writes hash + pi-state", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    writeFileSync(join(dir, "hashf"), "stale\n");
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const r = runImagebuildCase(dir, [
      'SMOKE_LOG="$PWD/smoke.log"',
      'smoke_probe() { printf \'%s\\n\' "$1" >> "$SMOKE_LOG"; }',
      'IMAGE_SMOKE=smoke_probe image_ensure img df epi hashf pistate 0',
    ].join("\n"));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Building image img \(dockerfile: df\)…/);
    assert.deepEqual(npxCalls(dir), ["npx --offline --no @ai-hero/sandcastle docker build-image --dockerfile df --image-name img"],
      "the stale path must rebuild with the caller's dockerfile");
    assert.deepEqual(dockerCalls(dir), ["docker image inspect img", "docker image inspect img"],
      "freshness probe, then the build's existence check — no rmi/prune on the plain path");
    assert.equal(readFileSync(join(dir, "smoke.log"), "utf8"), "img\n", "the smoke battery must run against the built image, before the state writes");
    assert.equal(readFileSync(join(dir, "hashf"), "utf8"), ensureHash(dir) + "\n", "the hash must be committed after the verified build");
    assert.equal(readFileSync(join(dir, "pistate"), "utf8"), "pi-core 1.2.3\n", "the pi-state manifest must be committed after the build");
    assert.match(r.stdout, /wrote hashf \+ pistate \(next run skips the build\)\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: an explicitly EMPTY build dockerfile keeps the default .sandcastle/ context (the interactive slice's shape)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    writeFileSync(join(dir, "hashf"), "stale\n");
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const r = runImagebuildCase(dir, 'IMAGE_SMOKE= image_ensure img df epi hashf pistate 0 ""');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(npxCalls(dir), ["npx --offline --no @ai-hero/sandcastle docker build-image --image-name img"],
      "no --dockerfile: the CLI builds <cwd>/.sandcastle as the context — the rendered interactive Dockerfile's COPY paths (entrypoint.sh, .pi/) are .sandcastle-relative");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: a drifted pi manifest forces the cache-defeating rebuild beside an unchanged hash", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    seedHash(dir);
    writeFileSync(join(dir, "pistate"), "pi-core 0.0.0\n");
    const r = runImagebuildCase(dir, 'IMAGE_SMOKE= image_ensure img df epi hashf pistate 0');
    assert.equal(r.status, 0, r.stderr);
    const dc = dockerCalls(dir);
    assert.deepEqual(
      {
        driftReason: /Host pi state changed since the last build — forcing a cache-defeating rebuild \(#153\):/.test(r.stdout),
        showsOldState: /< pi-core 0\.0\.0/.test(r.stdout),
        showsNewState: /> pi-core 1\.2\.3/.test(r.stdout),
        rebuilds: npxCalls(dir),
        forcedPathCalls: dc.length >= 4,
        comparesImageIds: dc[1]?.includes("--format") === true,
        cacheDefeats: dc.some((c) => c.includes("rmi -f")),
        prunesBuilder: dc.some((c) => c.includes("builder prune")),
        hashRewritten: readFileSync(join(dir, "hashf"), "utf8") === ensureHash(dir) + "\n",
        manifestRecommitted: readFileSync(join(dir, "pistate"), "utf8"),
      },
      {
        driftReason: true,
        showsOldState: true,
        showsNewState: true,
        rebuilds: ["npx --offline --no @ai-hero/sandcastle docker build-image --dockerfile df --image-name img"],
        forcedPathCalls: true,
        comparesImageIds: true,
        cacheDefeats: true,
        prunesBuilder: true,
        hashRewritten: true,
        manifestRecommitted: "pi-core 1.2.3\n",
      },
      "a drifted pi manifest forces the cache-defeating rebuild beside an unchanged hash: the reason and both drift renders reach stdout, the image is rebuilt and cache-defeated (freshness probe + old-ID check + existence check + new-ID check), and the hash + manifest are re-committed post-rebuild",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#283 image_ensure: REBUILD=1 forces the cache-defeating rebuild even when everything is fresh", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    ensureFixture(dir);
    seedHash(dir);
    writeFileSync(join(dir, "pistate"), "pi-core 1.2.3\n");
    const idfile = join(dir, "ids");
    writeFileSync(idfile, "sha256:old\nsha256:seed\nsha256:new\n");
    const r = runImagebuildCase(dir, 'image_ensure img df epi hashf pistate 1', { extraEnv: { DOCKER_INSPECT_IDFILE: idfile } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(npxCalls(dir).length, 1, "must rebuild");
    const dc = dockerCalls(dir);
    assert.ok(dc[0].includes("--format"), "the forced path must compare image IDs (old vs new) — no freshness probe precedes it on REBUILD=1");
    assert.ok(dc.some((c) => c.includes("rmi -f")) && dc.some((c) => c.includes("builder prune")), "must cache-defeat");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
