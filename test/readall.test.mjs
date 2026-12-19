import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAllFiles } from "../harness/lib/readall.mjs";

const withTree = (t, files) => {
  const dir = mkdtempSync(join(tmpdir(), "readall-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("a missing file fails the reader instead of inheriting the previous file's bytes", (t) => {
  const dir = withTree(t, { "first.txt": "first content" });
  assert.throws(() => readAllFiles(dir, ["missing.txt"]), /cannot read missing\.txt/);
  assert.throws(() => readAllFiles(dir, ["first.txt", "missing.txt"]), /cannot read missing\.txt/);
});

test("a legitimately empty file reads as an empty buffer", (t) => {
  const dir = withTree(t, { "empty.txt": "" });
  const files = readAllFiles(dir, ["empty.txt"]);
  assert.equal(files.size, 1);
  assert.deepEqual(files.get("empty.txt"), Buffer.alloc(0));
});

test("readable files keep the Map contract with their exact contents", (t) => {
  const dir = withTree(t, { "a.txt": "alpha\nbeta", "b.txt": "beta" });
  const files = readAllFiles(dir, ["a.txt", "b.txt"]);
  assert.deepEqual([...files.keys()], ["a.txt", "b.txt"]);
  assert.equal(files.get("a.txt").toString("utf8"), "alpha\nbeta");
  assert.equal(files.get("b.txt").toString("utf8"), "beta");
});
