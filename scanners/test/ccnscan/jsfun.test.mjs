/**
 * Seam: scanners/src/ccnscanlib/jsfun.py — which `function` tokens open a
 * signature (#1768). The census reads a bare `function` as a value reference
 * rather than a malformed declaration: `const fn = function;` is complete
 * valid JavaScript, and a scanner that refuses it reports FAIL ccn on code that
 * has no defect. The refusal stays for code that really is broken — a name
 * followed by neither `(` nor a body still exits 2 — so the rule narrows what
 * counts as a signature without widening what passes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extents, run, scanJson, writeTree } from "./helpers.mjs";

const REFERENCES = [
  ["a value after `=`", "const fn = function;\nexport { fn };\n", []],
  ["a call argument", "run(function);\n", []],
  ["an array element", "const a = [function];\nexport { a };\n", []],
  ["a comma-list member", "run(function, other);\n", []],
  ["a ternary branch", "export const p = true ? function : g;\n", []],
  ["an object property", "export const o = { a: function };\n", []],
  ["a return statement", "export function pick() { return function; }\n", ["pick"]],
  ["an arrow body", "export const h = () => function;\n", ["h"]],
  ["a default parameter", "export function f(cb = function) { return cb; }\n", ["f"]],
];

const SIGNATURES = [
  ["a named declaration", "export function real() { return 2; }\n", ["real"]],
  ["an anonymous expression", "export const g = function () { return 1; };\n", ["<function@1>"]],
  ["a generator", "export function *gen() { yield 1; }\n", ["gen"]],
  ["an async declaration", "export async function a() { return 4; }\n", ["a"]],
  ["a method shorthand", "export const o2 = { m() { return 3; } };\n", ["m"]],
];

const BROKEN = [
  ["a name with no parameter list", "export function broken ;\n", /is not followed by a parameter list/],
  ["an opened body that never closes", "export function broken () {\n", /no matching/],
  ["a body left open at end of file", "export function broken () { return 1;\n", /no matching/],
];

const tree = (src) => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-jsfun-"));
  writeTree(root, { "s.mjs": src });
  return root;
};

const namesOf = (src) => [...extents(tree(src)).keys()].sort();

test("#1768: a `function` used as a value scans clean and invents no function of its own", () => {
  for (const [shape, src, want] of REFERENCES) {
    const root = tree(src);
    const r = run([root]);
    assert.equal(r.status, 0, `a ${shape} must not be refused, got exit ${r.status}: ${r.stderr.trim()}`);
    assert.deepEqual(namesOf(src), want, `a ${shape} should report exactly ${JSON.stringify(want)}`);
  }
});

test("#1768: the reference rule leaves every real signature findable, under its own name", () => {
  for (const [shape, src, want] of SIGNATURES) {
    const root = tree(src);
    assert.equal(run([root]).status, 0, `a ${shape} must not be refused: ${run([root]).stderr.trim()}`);
    assert.deepEqual(namesOf(src), want, `${shape} should report exactly ${JSON.stringify(want)}`);
  }
});

test("#1768: a signature that really is broken still refuses with exit 2 — never a silent pass", () => {
  for (const [shape, src, want] of BROKEN) {
    const root = tree(src);
    const r = run([root]);
    assert.equal(r.status, 2, `a ${shape} must refuse, got exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, want, `a ${shape} must refuse for the stated reason, got: ${r.stderr.trim()}`);
    assert.doesNotMatch(r.stdout, /broken/, `a refused scan prints no census: ${r.stdout}`);
  }
});

test("#1768: every reference and signature shape scans clean in one tree, so one shape cannot mask another", () => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-jsfun-mixed-"));
  writeTree(
    root,
    Object.fromEntries([...REFERENCES, ...SIGNATURES].map(([shape, src], i) => [`s${i}.mjs`, src])),
  );
  const seen = scanJson(root);
  const got = [...new Set(seen.functions.map((f) => f.name))].sort();
  const want = [...new Set([...REFERENCES, ...SIGNATURES].flatMap(([, , names]) => names))].sort();
  assert.deepEqual(got, want, "the mixed tree must report exactly the union of the per-shape expectations");
});