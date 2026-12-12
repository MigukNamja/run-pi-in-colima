import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpTree } from "../harness/lib/cptree.mjs";

const fixture = () => {
  const base = mkdtempSync(join(tmpdir(), "cptree-"));
  const src = join(base, "src");
  const dest = join(base, "dest");
  mkdirSync(src, { recursive: true });
  mkdirSync(dest, { recursive: true });
  mkdirSync(join(src, "one", "two", "three"), { recursive: true });
  writeFileSync(join(src, "one", "a.txt"), "a");
  writeFileSync(join(src, "one", "two", "b.txt"), "b");
  writeFileSync(join(src, "one", "two", "three", "c.txt"), "c");
  writeFileSync(join(src, "top.txt"), "top", { mode: 0o640 });
  symlinkSync(join(src, "top.txt"), join(src, "link.txt"));
  return { base, src, dest };
};

const listing = (root) => {
  const pending = [root];
  const out = [];
  for (let i = 0; i < pending.length; i += 1) {
    const full = pending[i];
    const st = lstatSync(full);
    const rel = full.slice(root.length + 1);
    out.push(st.isSymbolicLink() ? `${rel}->${readlinkSync(full)}` : `${rel}:${(st.mode & 0o777).toString(8)}`);
    if (st.isDirectory()) for (const name of readdirSync(full).sort()) pending.push(join(full, name));
  }
  return out.sort();
};

const skipDeep = (s) => !s.endsWith("three");

const teardown = ({ base }) => {
  rmSync(base, { recursive: true, force: true });
};

test("cpTree copies a nested tree with the same contents, modes and symlink target", () => {
  const box = fixture();
  try {
    cpTree(box.src, box.dest);
    assert.deepEqual(listing(box.dest), listing(box.src));
  } finally {
    teardown(box);
  }
});

test("cpTree recreates a symlink as a symlink and leaves a filtered-out subtree absent", () => {
  const box = fixture();
  try {
    cpTree(box.src, box.dest, { filter: skipDeep });
    assert.equal(lstatSync(join(box.dest, "link.txt")).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(box.dest, "link.txt")), join(box.src, "top.txt"));
    assert.equal(existsSync(join(box.dest, "one", "two", "three")), false);
    assert.equal(readFileSync(join(box.dest, "one", "two", "b.txt"), "utf8"), "b");
  } finally {
    teardown(box);
  }
});

test("cpTree never reads a directory its filter rejects", () => {
  const box = fixture();
  try {
    mkdirSync(join(box.src, "sealed"), { recursive: true });
    writeFileSync(join(box.src, "sealed", "hidden.txt"), "hidden");
    chmodSync(join(box.src, "sealed"), 0o000);
    cpTree(box.src, box.dest, { filter: (s) => !s.endsWith("sealed") });
    assert.equal(existsSync(join(box.dest, "sealed")), false);
    assert.equal(readFileSync(join(box.dest, "top.txt"), "utf8"), "top");
  } finally {
    chmodSync(join(box.src, "sealed"), 0o755);
    teardown(box);
  }
});

test("cpTree makes the destination's parent directory when it is missing", () => {
  const box = fixture();
  try {
    cpTree(join(box.src, "one"), join(box.dest, "deep", "one"), {});
    assert.equal(readFileSync(join(box.dest, "deep", "one", "a.txt"), "utf8"), "a");
  } finally {
    teardown(box);
  }
});

test("cpTree keeps failing on a missing source exactly as it always did", () => {
  const box = fixture();
  try {
    assert.throws(() => cpTree(join(box.src, "nope"), join(box.dest, "x")), { code: "ENOENT" });
    assert.throws(() => cpTree(box.src, ""), { code: "ENOENT" });
    assert.throws(() => cpTree("", box.dest), { code: "ENOENT" });
  } finally {
    teardown(box);
  }
});

test("cpTree refuses a source, a destination or a filter that is not what it needs", () => {
  const box = fixture();
  try {
    assert.throws(() => cpTree(undefined, box.dest), { code: "ERR_ASSERTION" });
    assert.throws(() => cpTree(box.src, undefined), { code: "ERR_ASSERTION" });
    assert.throws(() => cpTree(box.src, join(box.dest, "x"), { filter: 7 }), { code: "ERR_ASSERTION" });
    assert.equal(existsSync(join(box.dest, "x")), false);
  } finally {
    teardown(box);
  }
});
