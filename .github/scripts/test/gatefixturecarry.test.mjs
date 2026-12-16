/**
 * Seam: .github/scripts/test/gatefixturecarry.mjs copyGateFixtures() — a relative require a carried
 * gate script makes must itself be carried, or a fixture tree whose child is handed that script
 * through NODE_OPTIONS dies at --require, and the run reports a missing TAP summary rather than the
 * module that was never copied.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { GATE_LIBS, GATE_SCRIPTS, GATE_TREES } from "./gatefixturecarry.mjs";

const SCRIPTS = resolve(import.meta.dirname, "..");
const ROOT = resolve(SCRIPTS, "..", "..");
const CARRIED_DIRS = [...GATE_LIBS.map((lib) => join(SCRIPTS, lib)), ...GATE_TREES.map((tree) => join(ROOT, tree))];
const RELATIVE_REQUIRE_RE = /(?:require\(|from\s+|import\()"(\.[^"]+)"/g;

function carriedFiles() {
  const files = GATE_SCRIPTS.filter((name) => /\.(mjs|cjs)$/.test(name)).map((name) => join(SCRIPTS, name));
  for (const dir of CARRIED_DIRS) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (/\.(mjs|cjs)$/.test(name)) files.push(join(dir, name));
  }
  return files;
}

function isCarried(target) {
  if (GATE_SCRIPTS.some((name) => resolve(SCRIPTS, name) === target)) return true;
  return CARRIED_DIRS.some((dir) => {
    const rest = relative(dir, target);
    return rest !== "" && !rest.startsWith("..") && !isAbsolute(rest);
  });
}

function everyRelativeRequire() {
  const found = [];
  for (const file of carriedFiles()) {
    const body = readFileSync(file, "utf8");
    for (const match of body.matchAll(RELATIVE_REQUIRE_RE)) {
      found.push({ from: relative(SCRIPTS, file), spec: match[1], target: resolve(dirname(file), match[1]) });
    }
  }
  return found;
}

test("the carry list names gate scripts that exist on disk", () => {
  const missing = GATE_SCRIPTS.filter((name) => !existsSync(join(SCRIPTS, name))).concat(GATE_TREES.filter((tree) => !existsSync(join(ROOT, tree))));
  assert.deepEqual(
    missing,
    [],
    `copyGateFixtures() copies every name in the carry list, and a name that matches no file is a list entry that silently copies nothing, so a fixture tree looks provisioned while the script it lacks is missing: ${JSON.stringify(missing)}`,
  );
});

test("a carried gate script's relative require is itself carried into the fixture tree", () => {
  const uncarried = everyRelativeRequire().filter((r) => !isCarried(r.target)).map((r) => `${r.from} -> ${r.spec}`);
  assert.deepEqual(
    uncarried,
    [],
    `a fixture tree is provisioned from the carry list alone, so a carried script that requires something uncarried hands its child a --require that fails to resolve. The child dies before a single test runs, the log has no TAP summary, and the verdict reads "the suite did not run" instead of naming the file that was never copied — suite-stalldump.cjs requiring ./suite-stalldump-darwin.cjs is that failure on darwin, where the require is gated on process.platform and so invisible on every other platform. Carry the target, or drop the require: ${JSON.stringify(uncarried)}`,
  );
});

test("a carried gate script's relative require resolves to a file", () => {
  const missing = everyRelativeRequire().filter((r) => !existsSync(r.target)).map((r) => `${r.from} -> ${r.spec}`);
  assert.deepEqual(
    missing,
    [],
    `every relative require is resolved against the tree the carry list copies from, so one that names no file is either a typo or a file the carry list is expected to provide by another name, and both fail the same way at runtime once the fixture tree is built: ${JSON.stringify(missing)}`,
  );
});