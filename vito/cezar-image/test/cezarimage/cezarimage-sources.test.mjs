import { test } from "node:test";
import assert from "node:assert/strict";
import { sourcesDigest, SOURCE_FILES } from "../../src/cezarimage/cezarimage-sources.mjs";
import { contextCopies } from "../../src/cezarimage/cezarimage-build.mjs";

const files = (over = {}) => Object.fromEntries(SOURCE_FILES.map((n) => [n, over[n] ?? `contents of ${n}`]));
const digest = (over) => sourcesDigest({ root: "/r", read: (p) => files(over)[String(p).replace("/r/", "")] });

test("the digest is stable, names every source, and changes when any source changes", () => {
  assert.equal(digest(), digest());
  assert.match(digest(), /^[0-9a-f]{16}$/);
  for (const name of SOURCE_FILES) assert.notEqual(digest({ [name]: "edited" }), digest(), name);
});

test("a renamed file does not collide with a renamed content", () => {
  const a = digest({ "vito/cezar-image/Dockerfile": "x" });
  const b = digest({ "vito/cezar-image/src/cezarimage/cezarimage-shared.mjs": "x" });
  assert.notEqual(a, b);
});

test("the digest tracks exactly the files the build copies out of the repo tree", () => {
  assert.deepEqual([...SOURCE_FILES].sort(), contextCopies().map(([src]) => src).sort());
});

test("the tools manifest is an image input, so a pin bump invalidates the image", () => {
  assert.ok(SOURCE_FILES.includes("vito/cezar/lib/tools.list"));
  assert.notEqual(digest({ "vito/cezar/lib/tools.list": "zanity|binary|0.7.19" }), digest());
});

test("the default digest reads the real tree, so a tracked source that goes missing is an error, never a blank", () => {
  assert.match(sourcesDigest(), /^[0-9a-f]{16}$/);
});
