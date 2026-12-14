import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyTree } from "../../src/afksync/afksync-copytree.mjs";

const DEPTH = 400;
const SEGMENT = "d";
const PATH_CEILING = 1000;

function rig(t) {
  const base = mkdtempSync(join(tmpdir(), "copytree-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, src: join(base, "src"), dest: join(base, "dest") };
}

function deepPath(base, depth) {
  let walked = base;
  for (let i = 0; i < depth; i++) walked = join(walked, SEGMENT);
  return walked;
}

test("copyTree copies nested files and directories", (t) => {
  const { src, dest } = rig(t);
  mkdirSync(join(src, "pkg", "lib"), { recursive: true });
  writeFileSync(join(src, "top.txt"), "top");
  writeFileSync(join(src, "pkg", "lib", "deep.txt"), "deep");
  copyTree(src, dest);
  assert.equal(readFileSync(join(dest, "top.txt"), "utf8"), "top");
  assert.equal(readFileSync(join(dest, "pkg", "lib", "deep.txt"), "utf8"), "deep");
  assert.equal(lstatSync(join(dest, "pkg", "lib")).isDirectory(), true);
});

test("copyTree replaces a destination symlink with a link to the same target", (t) => {
  const { base, src, dest } = rig(t);
  mkdirSync(src);
  writeFileSync(join(base, "outside.txt"), "outside");
  symlinkSync(join(base, "outside.txt"), join(src, "link.txt"));
  mkdirSync(dest);
  symlinkSync(join(base, "missing.txt"), join(dest, "link.txt"));
  copyTree(src, dest);
  assert.equal(lstatSync(join(dest, "link.txt")).isSymbolicLink(), true);
  assert.equal(readlinkSync(join(dest, "link.txt")), join(base, "outside.txt"));
});

test("copyTree links a source directory symlink instead of walking into it", (t) => {
  const { base, src, dest } = rig(t);
  mkdirSync(join(base, "elsewhere"));
  writeFileSync(join(base, "elsewhere", "kept.txt"), "kept");
  mkdirSync(src);
  symlinkSync(join(base, "elsewhere"), join(src, "branch"));
  copyTree(src, dest);
  assert.equal(lstatSync(join(dest, "branch")).isSymbolicLink(), true);
  assert.equal(lstatSync(join(dest, "branch")).isDirectory(), false);
});

test("copyTree overwrites a stale destination file instead of failing on it", (t) => {
  const { src, dest } = rig(t);
  mkdirSync(join(src, "pkg"), { recursive: true });
  writeFileSync(join(src, "pkg", "index.js"), "new");
  mkdirSync(join(dest, "pkg"), { recursive: true });
  writeFileSync(join(dest, "pkg", "index.js"), "stale");
  copyTree(src, dest);
  assert.equal(readFileSync(join(dest, "pkg", "index.js"), "utf8"), "new");
});

test("copyTree refuses a path that is not a string before it touches the filesystem", (t) => {
  const { base, dest } = rig(t);
  assert.throws(() => copyTree(123, dest), { code: "ERR_ASSERTION" });
  assert.throws(() => copyTree(base, 123), { code: "ERR_ASSERTION" });
  assert.equal(existsSync(dest), false);
});

test("copyTree walks a directory's entries in the order readdir listed them", (t) => {
  const { src, dest } = rig(t);
  mkdirSync(join(src, "pkg"), { recursive: true });
  for (const name of ["one.txt", "two.txt", "three.txt"]) writeFileSync(join(src, "pkg", name), name);
  const listed = readdirSync(join(src, "pkg"));
  const blocker = listed.at(-1);
  mkdirSync(join(dest, "pkg", blocker, "inner"), { recursive: true });
  assert.throws(() => copyTree(src, dest));
  for (const name of listed.slice(0, -1)) {
    assert.equal(readFileSync(join(dest, "pkg", name), "utf8"), name, `${name} was copied before ${blocker} stopped the run`);
  }
  assert.deepEqual(readdirSync(join(dest, "pkg", blocker)), ["inner"], `the ${blocker} the copy could not replace was left as it was`);
});

test(`copyTree carries a ${DEPTH}-directory-deep tree to its leaf`, (t) => {
  const { src, dest } = rig(t);
  const deep = deepPath(src, DEPTH);
  assert.ok(deep.length < PATH_CEILING, `the ${DEPTH}-deep path is ${deep.length} characters and a platform whose path limit is shorter refuses the mkdir below with ENAMETOOLONG before copyTree ever runs; lower DEPTH or shorten SEGMENT`);
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, "leaf.txt"), "leaf");
  copyTree(src, dest);
  assert.equal(readFileSync(join(deepPath(dest, DEPTH), "leaf.txt"), "utf8"), "leaf");
});