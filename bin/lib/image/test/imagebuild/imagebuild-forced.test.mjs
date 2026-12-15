/**
 * The imagebuild family's forced-rebuild sibling: the cache-defeat levers
 * (rmi -f + builder prune -f, both best-effort) and image_build_forced's
 * ID-verified contract — defeat precedes the build, an unchanged ID is a
 * cache replay with the pinned-container remedy, and a first build skips
 * the comparison but still defeats the cache.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runImagebuildCase, calls, idSequence } from "./imagebuild-helpers.mjs";

test("image_cache_defeat runs rmi -f then builder prune -f, tolerating both failing", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, "image_cache_defeat sandcastle:forced", { extraEnv: { DOCKER_RMI_EXIT: "1", DOCKER_PRUNE_EXIT: "1" } });
    assert.equal(r.status, 0, "both levers are best-effort — failure must not abort");
    assert.deepEqual(calls(dir, "docker.log"), [
      "docker rmi -f sandcastle:forced",
      "docker builder prune -f",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced: defeat precedes the build, ID change passes — call order pinned", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    const r = runImagebuildCase(dir, "image_build_forced sandcastle:forced", { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(calls(dir, "docker.log"), [
      "docker image inspect --format {{.Id}} sandcastle:forced",
      "docker rmi -f sandcastle:forced",
      "docker builder prune -f",
      "docker image inspect sandcastle:forced",
      "docker image inspect --format {{.Id}} sandcastle:forced",
    ]);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1, "exactly one build, through the shared sandcastle path");
    assert.match(npx[0], /--image-name sandcastle:forced/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced forwards the Dockerfile argument (AFK path)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    const r = runImagebuildCase(dir, "image_build_forced sandcastle:afk .sandcastle/Dockerfile.afk", { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1);
    assert.match(npx[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
    assert.match(npx[0], /--image-name sandcastle:afk/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced dies on an unchanged ID (cache replay) with the pinned-container remedy", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:same", "x", "sha256:same"]);
    const r = runImagebuildCase(dir, "image_build_forced sandcastle:forced", { extraEnv: env });
    assert.equal(r.status, 1, "a replay must not pass for a rebuild");
    assert.match(r.stderr, /replays cached layers/);
    assert.match(r.stderr, /sha256:same/);
    assert.match(r.stderr, /ancestor=sandcastle:forced/, "the remedy must name the exact inspect command");
    assert.equal(calls(dir, "npx.log").length, 1, "the build itself still ran");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_forced: first build (no pre-existing image) skips the ID comparison but still defeats the cache", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, "image_build_forced sandcastle:fresh", { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.equal(r.status, 1, "image_build's existence check still dies on a missing image");
    assert.match(r.stderr, /not found/);
    assert.doesNotMatch(r.stderr, /replays cached layers/, "no pre-build image → no ID comparison to fail");
    const log = calls(dir, "docker.log");
    assert.ok(log.some((l) => l.startsWith("docker rmi -f sandcastle:fresh")), "defeat runs even when the tag is absent (a BuildKit store survives a manual rmi)");
    assert.ok(log.some((l) => l === "docker builder prune -f"));
    assert.equal(calls(dir, "npx.log").length, 1, "the build was still attempted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
