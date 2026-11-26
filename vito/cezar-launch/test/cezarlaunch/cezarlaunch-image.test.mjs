import { test } from "node:test";
import assert from "node:assert/strict";
import { imageTag, requireImage } from "../../src/cezarlaunch/cezarlaunch-image.mjs";

const SHA = "a".repeat(40);

test("the launch needs an image that exists and carries the pinned sha label", () => {
  const calls = [];
  const tag = requireImage({ sha: SHA, docker: (a) => { calls.push(a); return `${SHA}\n`; } });
  assert.equal(tag, imageTag(SHA));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "image");
});

test("a missing image is refused and never built", () => {
  const calls = [];
  assert.throws(() => requireImage({ sha: SHA, docker: (a) => { calls.push(a); throw new Error("no such image"); } }), /never builds/);
  assert.ok(calls.every((a) => a[0] !== "build"));
});

test("a wrong or absent label is refused, and so is an unpinned sha", () => {
  assert.throws(() => requireImage({ sha: SHA, docker: () => "b".repeat(40) }), /sha label/);
  assert.throws(() => requireImage({ sha: SHA, docker: () => "" }), /sha label/);
  assert.throws(() => requireImage({ sha: "main", docker: () => SHA }), /unpinned/);
});
