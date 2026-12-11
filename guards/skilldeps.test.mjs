import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative } from "node:path";
import { parseHeader, findScripts, checkSkills, report } from "./skilldeps.mjs";

const HASH = String.fromCharCode(35);
const header = (deps) => [`${HASH} /// script`, `${HASH} dependencies = [${deps}]`, `${HASH} ///`, "print(1)", ""].join("\n");
const UNRESOLVABLE = '"no-such-package-skilldeps-fixture>=1.0"';

function skillsTree() {
  const root = mkdtempSync(join(tmpdir(), "skills-"));
  for (const [name, deps] of [["plain", '"markdown>=3.7"'], ["unresolvable", UNRESOLVABLE]]) {
    mkdirSync(join(root, name, "scripts"), { recursive: true });
    writeFileSync(join(root, name, "scripts", "tool.py"), header(deps));
  }
  return root;
}
const FIX = skillsTree();
const CLI = resolve(import.meta.dirname, "skilldeps.mjs");

function fakeUv(exitFor) {
  const dir = mkdtempSync(join(tmpdir(), "skilldeps-"));
  const log = join(dir, "log");
  const bin = join(dir, "uv");
  writeFileSync(bin, `#!/bin/sh\necho "$UV_OFFLINE $*" >> "${log}"\ncat > /dev/null\n${exitFor}\n`);
  chmodSync(bin, 0o755);
  return { dir, bin, log };
}

test("parseHeader reads the declared dependencies and null when no block", () => {
  const t = readFileSync(join(FIX, "unresolvable/scripts/tool.py"), "utf8");
  assert.deepEqual(parseHeader(t), ["no-such-package-skilldeps-fixture>=1.0"]);
  assert.equal(parseHeader("print(1)\n"), null);
});

test("satisfiable dependencies: exit 0 and no skill named", () => {
  const u = fakeUv("exit 0");
  const r = report(checkSkills(join(FIX, "plain"), u.bin));
  assert.equal(r.code, 0);
  assert.equal(r.text, "");
});

test("unsatisfiable fixture: exit 1 naming the dependency and the ticket", () => {
  const u = fakeUv("echo 'No solution found' >&2; exit 1");
  const r = spawnSync("node", [CLI, FIX], { encoding: "utf8", env: { ...process.env, UV_BIN: u.bin } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no-such-package-skilldeps-fixture/);
  assert.match(r.stderr, /#1612/);
});

test("uv absent: unknown, exit 2, never a silent pass", () => {
  const r = report(checkSkills(join(FIX, "plain"), "/nonexistent/uv-absent"));
  assert.equal(r.code, 2);
  assert.match(r.text, /UNKNOWN/);
});

test("a refused resolve (exit other than 1) is unknown", () => {
  const u = fakeUv("exit 2");
  assert.equal(report(checkSkills(join(FIX, "plain"), u.bin)).code, 2);
});

test("unreadable skills directory is unknown", () => {
  assert.equal(report(checkSkills(join(FIX, "missing"), "uv")).code, 2);
});

test("findScripts answers the tree's scripts in path order", () => {
  const scripts = findScripts(FIX);
  assert.deepEqual(scripts.map((s) => relative(FIX, s.path)), [
    join("plain", "scripts", "tool.py"),
    join("unresolvable", "scripts", "tool.py"),
  ]);
});

test("a directory whose name starts with two dots is inside the tree", () => {
  const root = mkdtempSync(join(tmpdir(), "skills-dots-"));
  mkdirSync(join(root, "..cache", "scripts"), { recursive: true });
  writeFileSync(join(root, "..cache", "scripts", "tool.py"), header('"markdown>=3.7"'));
  assert.deepEqual(findScripts(root).map((s) => relative(root, s.path)), [join("..cache", "scripts", "tool.py")], "a name that merely begins with two dots is a directory inside the tree, not a way out of it");
});

test("the entry points refuse a value that is not what they read", () => {
  assert.throws(() => parseHeader(42), { name: "AssertionError" });
  assert.throws(() => findScripts(42), { name: "AssertionError" });
  assert.throws(() => checkSkills(42, "uv"), { name: "AssertionError" });
  assert.throws(() => report("no rows"), { name: "AssertionError" });
});

test("the check resolves offline and never installs", () => {
  const u = fakeUv("exit 0");
  checkSkills(FIX, u.bin);
  const lines = readFileSync(u.log, "utf8").trim().split("\n");
  assert.ok(lines.length >= 2);
  for (const l of lines) {
    assert.match(l, /^1 pip compile --offline /);
    assert.doesNotMatch(l, /\b(install|sync|add|run)\b/);
  }
});
