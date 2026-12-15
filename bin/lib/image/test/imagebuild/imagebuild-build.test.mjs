/**
 * The imagebuild family's plain-build sibling: image_build's flag surface
 * (explicit tag, the --dockerfile passthrough, the IMAGE_BUILD_ARGS list,
 * the default .sandcastle/ context, the missing-image refusal) and
 * image_build_maybe_forced's FORCE dispatch.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runImagebuildCase, calls, idSequence } from "./imagebuild-helpers.mjs";

test("image_build passes --dockerfile + explicit --image-name for repo-root-context builds", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, 'image_build sandcastle:foo .sandcastle/Dockerfile.afk');
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1, "exactly one build command");
    assert.match(npx[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
    assert.match(npx[0], /--image-name sandcastle:foo/);
    assert.equal(calls(dir, "docker.log").length, 1, "exactly one post-build existence check");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build appends the IMAGE_BUILD_ARGS passthrough list verbatim (#283)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, 'IMAGE_BUILD_ARGS="--build-arg X=1 --build-arg Y=hello world" image_build sandcastle:foo df');
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1);
    assert.match(npx[0], /--dockerfile df --image-name sandcastle:foo --build-arg X=1 --build-arg Y=hello world$/,
      "IMAGE_BUILD_ARGS and any future caller must reach npx as an unquoted shlex list");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build without a Dockerfile argument uses the default .sandcastle/ context", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, 'image_build sandcastle:bar');
    assert.equal(r.status, 0, r.stderr);
    const npx = calls(dir, "npx.log");
    assert.equal(npx.length, 1);
    assert.ok(!npx[0].includes("--dockerfile"), "no --dockerfile flag for the default context");
    assert.match(npx[0], /--image-name sandcastle:bar/, "the tag must ALWAYS be explicit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build dies when the built image is missing (tag went somewhere else)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, 'image_build sandcastle:baz', { extraEnv: { DOCKER_INSPECT_EXIT: "1" } });
    assert.equal(r.status, 1, "missing image after build must be fatal");
    assert.match(r.stderr, /ERROR: built image sandcastle:baz not found/);
    assert.equal(calls(dir, "npx.log").length, 1, "the build itself must still have run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_maybe_forced dispatches: FORCE=1 → forced path; FORCE=0 → plain build", () => {
  let dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const env = idSequence(dir, ["sha256:old", "x", "sha256:new"]);
    let r = runImagebuildCase(dir, 'image_build_maybe_forced sandcastle:m1 1', { extraEnv: env });
    assert.equal(r.status, 0, r.stderr);
    const forced = calls(dir, "docker.log");
    assert.ok(forced.some((l) => l === "docker rmi -f sandcastle:m1"), "forced path must rmi");
    assert.ok(forced.some((l) => l === "docker builder prune -f"), "forced path must prune");
    assert.equal(calls(dir, "npx.log").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, 'image_build_maybe_forced sandcastle:m0 0');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(calls(dir, "docker.log"), ["docker image inspect sandcastle:m0"]);
    assert.equal(calls(dir, "npx.log").length, 1);
    assert.match(calls(dir, "npx.log")[0], /--image-name sandcastle:m0/);
    assert.ok(!calls(dir, "npx.log")[0].includes("--dockerfile"), "no --dockerfile for the default context");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("image_build_maybe_forced forwards the Dockerfile argument on both paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const r = runImagebuildCase(dir, 'image_build_maybe_forced sandcastle:afk 0 .sandcastle/Dockerfile.afk');
    assert.equal(r.status, 0, r.stderr);
    assert.match(calls(dir, "npx.log")[0], /--dockerfile \.sandcastle\/Dockerfile\.afk/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
