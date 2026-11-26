import { test } from "node:test";
import assert from "node:assert/strict";
import { imageTag, requireImage } from "../../src/cezarlaunch/cezarlaunch-image.mjs";

const SHA = "a".repeat(40);
const SOURCES = "s".repeat(16);

const docker = ({ sha = SHA, sources = SOURCES, calls = [] } = {}) => (a) => {
  calls.push(a);
  return (String(a[3]).includes("sources") ? sources : sha) + "\n";
};

test("the launch needs an image that exists, carries the pinned sha and these sources", () => {
  const calls = [];
  const tag = requireImage({ sha: SHA, sources: SOURCES, docker: docker({ calls }) });
  assert.equal(tag, imageTag(SHA));
  assert.equal(calls.length, 2);
  assert.ok(calls.every((a) => a[0] === "image"));
});

test("an image built from other cezar-image sources is refused with the rebuild named", () => {
  assert.throws(() => requireImage({ sha: SHA, sources: SOURCES, docker: docker({ sources: "other" }) }), /different cezar-image sources.*rebuild/);
  assert.throws(() => requireImage({ sha: SHA, sources: SOURCES, docker: docker({ sources: "" }) }), /different cezar-image sources/);
});

test("a missing image is refused and never built", () => {
  const calls = [];
  assert.throws(() => requireImage({ sha: SHA, sources: SOURCES, docker: () => { calls.push(["image"]); throw new Error("no such image"); } }), /never builds/);
  assert.ok(calls.every((a) => a[0] !== "build"));
});

test("a wrong or absent sha label is refused, and so is an unpinned sha", () => {
  assert.throws(() => requireImage({ sha: SHA, sources: SOURCES, docker: docker({ sha: "b".repeat(40) }) }), /sha label/);
  assert.throws(() => requireImage({ sha: SHA, sources: SOURCES, docker: docker({ sha: "" }) }), /sha label/);
  assert.throws(() => requireImage({ sha: "main", docker: docker() }), /unpinned/);
});
