/**
 * Seam: scanners/src/ccnscanlib/jsfun.py — which `function` tokens open a
 * signature (#1768). The census reads a bare `function` as a value reference
 * rather than a malformed declaration: `const fn = function;` is complete
 * valid JavaScript, and a scanner that refuses it reports FAIL ccn on code
 * that has no defect. The refusal stays for code that really is broken — a
 * reserved word, or no token at all, where a signature belongs still exits 2
 * — so the rule narrows what counts as a signature without widening what
 * passes. Every case below pairs with its counterpart: each shape that must
 * now pass has one that must still refuse.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extents, run, scanJson, writeTree } from "./helpers.mjs";

const LEAVES = [];

const tree = (files) => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-jsfun-"));
  LEAVES.push(root);
  writeTree(root, files);
  return root;
};

after(() => {
  for (const dir of LEAVES) rmSync(dir, { recursive: true, force: true });
});

const REFERENCES = [
  ["a value after `=`", { "s.mjs": "const fn = function;\nexport { fn };\n" }, []],
  ["a call argument", { "s.mjs": "run(function);\n" }, []],
  ["an array element", { "s.mjs": "const a = [function];\nexport { a };\n" }, []],
  ["a comma-list member", { "s.mjs": "run(function, other);\n" }, []],
  ["a ternary branch", { "s.mjs": "export const p = true ? function : g;\n" }, []],
  ["an object property", { "s.mjs": "export const o = { a: function };\n" }, []],
  ["a property key", { "s.mjs": "export const o = { function: 1 };\n" }, []],
  ["a return statement", { "s.mjs": "export function pick() { return function; }\n" }, ["pick"]],
  ["an arrow body", { "s.mjs": "export const h = () => function;\n" }, ["h"]],
  ["a default parameter", { "s.mjs": "export function f(cb = function) { return cb; }\n" }, ["f"]],
];

const SIGNATURES = [
  ["a named declaration", { "s.mjs": "export function real() { return 2; }\n" }, ["real"]],
  ["an anonymous expression", { "s.mjs": "export const g = function () { return 1; };\n" }, ["<function@1>"]],
  ["a generator", { "s.mjs": "export function *gen() { yield 1; }\n" }, ["gen"]],
  ["an async declaration", { "s.mjs": "export async function a() { return 4; }\n" }, ["a"]],
  ["a method shorthand", { "s.mjs": "export const o2 = { m() { return 3; } };\n" }, ["m"]],
];

const BROKEN = [
  ["a name with no parameter list", "export function broken ;\n", /is not followed by a parameter list/],
  ["a reserved word where a name belongs", "export function if () {}\n", /is not followed by a parameter list/],
  ["a reserved word after async", "export async function if () {}\n", /is not followed by a parameter list/],
  ["a file that stops at the keyword", "export function\n", /is not followed by a parameter list/],
  ["a file that stops at the star", "export function *\n", /is not followed by a parameter list/],
  ["an opened body that never closes", "export function broken () {\n", /no matching/],
  ["a body left open at end of file", "export function broken () { return 1;\n", /no matching/],
];

const namesOf = (root) => [...extents(root).keys()].sort();

test("#1768: a `function` used as a value scans clean and invents no function of its own", () => {
  for (const [shape, files, want] of REFERENCES) {
    const root = tree(files);
    const r = run([root]);
    assert.equal(r.status, 0, `a ${shape} must not be refused, got exit ${r.status}: ${r.stderr.trim()}`);
    assert.deepEqual(namesOf(root), want, `a ${shape} should report exactly ${JSON.stringify(want)}`);
  }
});

test("#1768: the reference rule leaves every real signature findable, under its own name", () => {
  for (const [shape, files, want] of SIGNATURES) {
    const root = tree(files);
    const r = run([root]);
    assert.equal(r.status, 0, `a ${shape} must not be refused: ${r.stderr.trim()}`);
    assert.deepEqual(namesOf(root), want, `${shape} should report exactly ${JSON.stringify(want)}`);
  }
});

test("#1768: reading a value reference never widens what passes — every malformed signature still refuses", () => {
  for (const [shape, src, want] of BROKEN) {
    const root = tree({ "s.mjs": src });
    const r = run([root]);
    assert.equal(r.status, 2, `a ${shape} must refuse, got exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, want, `a ${shape} must refuse for the stated reason, got: ${r.stderr.trim()}`);
    assert.doesNotMatch(r.stdout, /broken|if/, `a refused scan prints no census: ${r.stdout}`);
  }
});

test("#1768: every reference and signature shape scans clean in one tree, so one shape cannot mask another", () => {
  const root = tree(Object.fromEntries([...REFERENCES, ...SIGNATURES].map(([shape, files], i) => [`s${i}.mjs`, Object.values(files)[0]])));
  const got = [...new Set(scanJson(root).functions.map((f) => f.name))].sort();
  const want = [...new Set([...REFERENCES, ...SIGNATURES].flatMap(([, , names]) => names))].sort();
  assert.deepEqual(got, want, "the mixed tree must report exactly the union of the per-shape expectations");
});