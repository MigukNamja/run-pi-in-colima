import { test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyTree } from "../../src/cezarlaunch/cezarlaunch-copytree.mjs";

function stage(t) {
  const base = mkdtempSync(join(tmpdir(), "launch-copytree-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, src: join(base, "extension"), dest: join(base, "staged") };
}

const layout = (root) => readdirSync(root, { withFileTypes: true })
  .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
  .sort();

test("the launcher stages a nested extension directory whole", (t) => {
  const { src, dest } = stage(t);
  mkdirSync(join(src, "lib"), { recursive: true });
  writeFileSync(join(src, "index.js"), "module.exports = 1");
  writeFileSync(join(src, "lib", "deep.js"), "deep");
  copyTree(src, dest);
  assert.equal(readFileSync(join(dest, "index.js"), "utf8"), "module.exports = 1");
  assert.equal(readFileSync(join(dest, "lib", "deep.js"), "utf8"), "deep");
  assert.equal(layout(dest).join(","), "index.js,lib/");
});

test("staging replaces a stale staged file instead of failing on it", (t) => {
  const { src, dest } = stage(t);
  mkdirSync(join(src, "lib"), { recursive: true });
  mkdirSync(join(dest, "lib"), { recursive: true });
  writeFileSync(join(src, "lib", "index.js"), "fresh");
  writeFileSync(join(dest, "lib", "index.js"), "stale");
  copyTree(src, dest);
  assert.equal(readFileSync(join(dest, "lib", "index.js"), "utf8"), "fresh");
});

test("staging keeps a source symlink as a link rather than following it", (t) => {
  const { base, src, dest } = stage(t);
  mkdirSync(join(base, "shared"));
  writeFileSync(join(base, "shared", "target.js"), "shared");
  mkdirSync(src);
  symlinkSync(join(base, "shared"), join(src, "shared"));
  copyTree(src, dest);
  assert.equal(lstatSync(join(dest, "shared")).isSymbolicLink(), true);
  assert.equal(readlinkSync(join(dest, "shared")), join(base, "shared"));
});

test("the staged tree the launcher walks matches the source tree it copied", (t) => {
  const { src, dest } = stage(t);
  for (const name of ["advisor", "subagent", "nested"]) {
    mkdirSync(join(src, name), { recursive: true });
    writeFileSync(join(src, name, "index.ts"), name);
  }
  copyTree(src, dest);
  assert.deepEqual(layout(dest), layout(src));
  for (const name of ["advisor", "subagent", "nested"]) {
    assert.equal(readFileSync(join(dest, name, "index.ts"), "utf8"), name);
  }
});
