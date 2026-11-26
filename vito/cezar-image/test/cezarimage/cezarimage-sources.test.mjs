import { test } from "node:test";
import assert from "node:assert/strict";
import { sourcesDigest, SOURCE_FILES } from "../../src/cezarimage/cezarimage-sources.mjs";

const files = (over = {}) => Object.fromEntries(SOURCE_FILES.map((n) => [n, over[n] ?? `contents of ${n}`]));
const digest = (over) => sourcesDigest({ root: "/r", read: (p) => files(over)[String(p).replace("/r/", "")] });

test("the digest is stable, names every source, and changes when any source changes", () => {
  assert.equal(digest(), digest());
  assert.match(digest(), /^[0-9a-f]{16}$/);
  for (const name of SOURCE_FILES) assert.notEqual(digest({ [name]: "edited" }), digest(), name);
});

test("a renamed file does not collide with a renamed content", () => {
  const a = digest({ "Dockerfile": "x" });
  const b = digest({ "src/cezarimage/cezarimage-shared.mjs": "x" });
  assert.notEqual(a, b);
});
