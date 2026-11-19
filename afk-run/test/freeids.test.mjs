import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "afk-run", "src", "freeids.mjs");

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "freeids-"));
  const git = (args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@example.invalid"]);
  git(["config", "user.name", "t"]);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  return { dir, git, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function check(dir, extra = []) {
  const r = spawnSync("node", ["--expose-internals", CLI, "--root", dir, ...extra], { encoding: "utf8" });
  return { status: r.status, verdict: r.status === 2 ? null : JSON.parse(r.stdout), stderr: r.stderr };
}

const RESOLVING = `#!/usr/bin/env node
import { join as pathJoin } from "node:path";
import * as fs from "node:fs";
import def, { a as b } from "./other.mjs";
export { b as renamed, pathJoin };
export * from "./other.mjs";
export { x } from "./other.mjs";
export default function entry(first, { second, third: [fourth] = [] }, ...rest) {
  label: for (const item of rest) { if (item) continue label; else break label; }
  return [first, second, fourth, hoisted(), arguments.length, import.meta.url, fs, def, b, typeof maybeMissing];
}
function hoisted() { return later; }
var later = 1;
let counter = 0;
const { alpha, beta: gamma = alpha, ...others } = { alpha: 1 };
class Base { static #secret = 1; #priv = 2; static { var inStatic = 1; Base.v = inStatic; } get [alpha]() { return #priv in this; } method() { return Base.#secret; } }
class Derived extends Base { field = counter; static other = Derived; }
const Named = class Inner { make() { return new Inner(); } };
const arrow = (p = counter, q = p) => ({ p, q, gamma, others, shorthand: p, [q]: 1 });
try { arrow(); } catch ({ message }) { console.log(message); } finally { counter++; }
try { arrow(); } catch { counter--; }
for (let i = 0, j = 1; i < j; i++) counter += i;
for (const k in { a: 1 }) counter += k.length;
for (var v of [1]) counter += v;
switch (counter) { case 1: { const scoped = 2; counter = scoped; break; } default: let other = 3; counter = other; }
({ counter } = { counter: 5 });
[counter] = [6];
export { counter, Derived, Named };
const fn = function recursive(n) { return n ? recursive(n - 1) : new.target ?? v; };
await Promise.resolve(globalThis.process?.env?.HOME ?? fn);
`;

const FLAGGED = {
  "require.mjs": ["const x = require(\"node:fs\");\n", "require"],
  "dirname.mjs": ["export const here = __dirname;\n", "__dirname"],
  "moved.mjs": ["export function pick(a) {\n  return a ? 1 : spawnSync(\"git\");\n}\n", "spawnSync"],
  "default-param.mjs": ["export function f(deps = { missingHelper }) { return deps; }\n", "missingHelper"],
  "computed.mjs": ["export const o = { [missingKey]: 1 };\n", "missingKey"],
  "member-object.mjs": ["export const y = missingObject.prop;\n", "missingObject"],
  "assign.mjs": ["undeclaredTarget = 1;\n", "undeclaredTarget"],
  "block-scope.mjs": ["{ let inner = 1; }\nexport const z = inner;\n", "inner"],
  "catch-scope.mjs": ["try { throw 1; } catch (err) { err; }\nexport const w = err;\n", "err"],
  "class-expr.mjs": ["const K = class Inside {};\nexport const u = Inside;\n", "Inside"],
  "extends.mjs": ["export class C extends MissingBase {}\n", "MissingBase"],
  "arrow-scope.mjs": ["export const g = (param) => param;\nexport const h = param;\n", "param"],
};

test("#874 a module whose every name resolves passes, across hoisting, patterns, classes, labels, export forms and typeof guards", () => {
  const h = fixture({ "ok.mjs": RESOLVING, "other.mjs": "export const a = 1;\nexport const x = 2;\nexport default 3;\n" });
  try {
    const r = check(h.dir);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.verdict.verdict, "pass");
    assert.deepEqual(r.verdict.findings, []);
    assert.equal(r.verdict.checked, 2);
  } finally {
    h.cleanup();
  }
});

test("#874 a planted unimported name refuses with the file, line and name — one finding per planted case", () => {
  const files = Object.fromEntries(Object.entries(FLAGGED).map(([rel, [text]]) => [rel, text]));
  const h = fixture(files);
  try {
    const r = check(h.dir);
    assert.equal(r.status, 1);
    assert.equal(r.verdict.verdict, "refuse");
    assert.equal(r.verdict.kind, "freeids");
    const byPath = Object.fromEntries(r.verdict.findings.map((f) => [f.path, f.name]));
    for (const [rel, [, name]] of Object.entries(FLAGGED)) assert.equal(byPath[rel], name, rel);
    assert.equal(r.verdict.findings.length, Object.keys(FLAGGED).length, "no resolving name in a planted file is reported");
    assert.equal(r.verdict.findings.find((f) => f.path === "moved.mjs").line, 2);
    assert.match(r.stderr, /freeids: refuse \(freeids\)/);
  } finally {
    h.cleanup();
  }
});

test("#874 only the judged .mjs set is read: tests, fixtures, non-mjs and an unparsable file are each handled by the same rule the coverage gate uses", () => {
  const h = fixture({
    "src/real.mjs": "export const ok = 1;\n",
    "test/t.test.mjs": "undeclaredInTest();\n",
    "fixtures/f.mjs": "undeclaredInFixture();\n",
    "notes.txt": "undeclaredInText\n",
    "src/broken.mjs": "export const = ;\n",
  });
  try {
    const r = check(h.dir);
    assert.equal(r.status, 1);
    assert.deepEqual(r.verdict.findings.map((f) => f.path), ["src/broken.mjs"]);
    assert.match(r.verdict.findings[0].name, /^<unparsable: /);
    assert.equal(r.verdict.checked, 2);
  } finally {
    h.cleanup();
  }
});

test("#874 --head judges a treeish rather than the working tree, and --json writes the verdict", () => {
  const h = fixture({ "m.mjs": "export const ok = 1;\n" });
  try {
    const clean = h.git(["rev-parse", "HEAD^{tree}"]).trim();
    writeFileSync(join(h.dir, "m.mjs"), "export const bad = nope;\n");
    h.git(["add", "-A"]);
    h.git(["commit", "-q", "-m", "bad"]);
    const out = join(h.dir, "tmp", "verdict.json");
    assert.equal(check(h.dir, ["--head", clean]).status, 0);
    const r = check(h.dir, ["--json", out]);
    assert.equal(r.status, 1);
    assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), r.verdict);
  } finally {
    h.cleanup();
  }
});

test("#874 without a loadable parser the checker exits 2 and names the way to run it, never a silent pass", () => {
  const r = spawnSync("node", [CLI, "--root", ROOT], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot load a parser — .*--expose-internals/);
  const noRoot = spawnSync("node", ["--expose-internals", CLI], { encoding: "utf8" });
  assert.equal(noRoot.status, 2);
  assert.match(noRoot.stderr, /usage:/);
});

test("#874 the repo's own judged .mjs set resolves, the 26 afksync-*.mjs modules included", () => {
  const r = check(ROOT);
  assert.equal(r.status, 0, r.verdict?.detail ?? r.stderr);
  assert.ok(r.verdict.checked > 100);
});
