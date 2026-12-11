import { test } from "node:test";
import assert from "node:assert/strict";
import { looksBinary, resolveLang } from "../src/nocomments/lang.mjs";

test("lang: two template suffixes unwrap before the extension is read", () => {
  assert.equal(resolveLang("comment-gate/src/nocomments/lang.mjs.tpl.tpl"), "js");
});

test("lang: a name that is nothing but a template suffix names no language", () => {
  assert.equal(resolveLang("app.tpl"), null);
});

test("lang: a Dockerfile keeps its language under a template suffix", () => {
  assert.equal(resolveLang("bin/lib/slice/tpl/Dockerfile.tpl"), "dockerfile");
});

test("lang: a NUL byte inside the probe marks the content binary", () => {
  assert.equal(looksBinary(Buffer.from([0x65, 0x00, 0x63])), true);
});

test("lang: a NUL byte past the probe leaves the content text", () => {
  assert.equal(looksBinary(Buffer.concat([Buffer.alloc(8192, 0x65), Buffer.from([0])])), false);
});
