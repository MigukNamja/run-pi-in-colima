/**
 * Seam: scanners/src/ccnscanlib/jsfun.py — where a `function` token opens a
 * signature and where it only names a property (#1768). `obj.function`,
 * `obj?.function`, `{ function: 1 }` and a `function` class field are valid
 * JavaScript that names no function, so a scan that refuses one reports
 * FAIL ccn on code with no defect and blocks a push. Every shape below is
 * checked against node's own parser before the scanner is asked about it,
 * because a fixture that is not valid JavaScript cannot justify a rule — the
 * nine shapes #1768 named as valid are all SyntaxErrors. A `function` that is
 * neither a signature nor a property still refuses: the scanner refuses what
 * it cannot decide, and a token that opens nothing decides nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extents, runCcnscan, writeTree } from "./helpers.mjs";

const PROPERTIES = [
  ["a member access", "const a = obj.function;\n", []],
  ["an optional member access", "const b = obj?.function;\n", []],
  ["a member call", "const c = obj.function(x);\n", []],
  ["a member assignment", "obj.function = 1;\n", []],
  ["an object key", "const o = { function: 1 };\n", []],
  ["a class field", "class C { function = 1; }\n", []],
  ["a method named `function`", "class C { function() { return 1; } }\n", ["<function@1>"]],
  ["a getter named `function`", "const o3 = { get function() { return 1; } };\n", ["<function@1>"]],
  ["a static async method named `function`", "class D { static async function() { return 1; } }\n", ["<function@1>"]],
];

const SIGNATURES = [
  ["a named declaration", "export function real() { return 1; }\n", ["real"]],
  ["an anonymous expression", "export const g = function () { return 1; };\n", ["<function@1>"]],
  ["a generator", "export function *gen() { yield 1; }\n", ["gen"]],
  ["a method shorthand", "export const o2 = { m() { return 3; } };\n", ["m"]],
];

const REFUSED = [
  ["a `function` value, which JavaScript rejects", "const fn = function;\n", /is not followed by a parameter list/],
  ["a name with no parameter list", "export function broken ;\n", /is not followed by a parameter list/],
  ["a brace with no close", "export function broken { }\n", /is not followed by a parameter list/],
  ["a body left open at end of file", "export function broken () { return 1;\n", /no matching/],
];

const treeOf = (src) => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-jsfun-"));
  writeTree(root, { "s.mjs": src });
  return root;
};

const namesOf = (root) => [...extents(root).keys()].sort();

test("#1768: a `function` naming a property scans clean — and node parses every one of these shapes", () => {
  for (const [shape, src, want] of PROPERTIES) {
    const root = treeOf(src);
    const parsed = spawnSync(process.execPath, ["--check", join(root, "s.mjs")], { encoding: "utf8" });
    assert.equal(parsed.status, 0, `a ${shape} must be valid JavaScript to justify this rule: ${parsed.stderr.trim()}`);
    const r = runCcnscan([root]);
    assert.equal(r.status, 0, `a ${shape} must not be refused, got exit ${r.status}: ${r.stderr.trim()}`);
    assert.deepEqual(namesOf(root), want, `a ${shape} should report exactly ${JSON.stringify(want)}`);
  }
});

test("#1768: the property rule leaves every real signature findable, under its own name", () => {
  for (const [shape, src, want] of SIGNATURES) {
    const root = treeOf(src);
    const r = runCcnscan([root]);
    assert.equal(r.status, 0, `a ${shape} must not be refused: ${r.stderr.trim()}`);
    assert.deepEqual(namesOf(root), want, `${shape} should report exactly ${JSON.stringify(want)}`);
  }
});

test("#1768: a `function` that is neither a signature nor a property still refuses with exit 2", () => {
  for (const [shape, src, want] of REFUSED) {
    const r = runCcnscan([treeOf(src)]);
    assert.equal(r.status, 2, `a ${shape} must refuse, got exit ${r.status}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, want, `a ${shape} must refuse for the stated reason, got: ${r.stderr.trim()}`);
    assert.doesNotMatch(r.stdout, /s\.mjs/, `a refused scan prints no census: ${r.stdout}`);
  }
});
