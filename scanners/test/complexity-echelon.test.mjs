import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { baseTree, fn, cleanup, commitOn, copyChecker, gate, gitTrimmed, makeEchelonRepo, echelonTree } from "./complexity-echelon-helpers.mjs";

function mutate(files, { base = "main", prep = baseTree() } = {}) {
  const dir = makeEchelonRepo(prep);
  const remove = Object.keys(prep).filter((p) => !(p in files));
  commitOn(dir, files, remove);
  const r = gate(dir, base);
  return { dir, ...r };
}

function one(t, pattern) {
  assert.equal(t.status, 1, `expected a finding: ${t.out}${t.err}`);
  assert.equal(t.findings.length, 1, `exactly one finding expected, got: ${t.findings.join(" | ")}`);
  assert.match(t.findings[0], pattern);
  cleanup(t.dir);
}

const withModules = (modules, echelons, up = []) => echelonTree({ modules, echelons, up });

const renamed = (echelons) => ({ ...withModules({ a: ["b"], b: ["c"], cc: [] }, echelons), "bin/cc.sh": fn("c") });

test("today's shape passes: legal edges need no baseline edit", () => {
  const t = mutate(baseTree());
  assert.equal(t.status, 0, t.out);
  cleanup(t.dir);
});

test("a new module with no manifest entry is one finding", () => {
  const files = withModules({ a: ["b"], b: ["c"], c: [], d: [] }, { a: 30, b: 20, c: 10 });
  one(mutate(files), /^FINDING no echelon: d /);
});

test("a new module with an echelon below its deepest dependency prints the range and a suggestion, not a cascade", () => {
  const files = withModules({ a: ["b"], b: ["c"], c: [], d: ["a"] }, { a: 30, b: 20, c: 10, d: 5 });
  one(mutate(files), /^FINDING echelon range: new module d .*30\.\.\+inf.* set it to 30/);
});

test("a new module above its shallowest dependent is out of range", () => {
  const prep = withModules({ a: ["b"], b: ["c"], c: [], e: [] }, { a: 30, b: 20, c: 10, e: 15 });
  const files = withModules({ a: ["b"], b: ["c"], c: [], d: [], e: ["d"] }, { a: 30, b: 20, c: 10, d: 25, e: 15 });
  one(mutate(files, { prep }), /^FINDING echelon range: new module d .*-inf\.\.15/);
});

test("an entry matching no module is one finding", () => {
  one(mutate(withModules({ a: ["b"], b: ["c"], c: [] }, { a: 30, b: 20, c: 10, zz: 5 })), /^FINDING orphan echelon: .* for zz,/);
});

test("flipping an existing module's relative order is one finding, not one per edge", () => {
  one(mutate(withModules({ a: ["b"], b: ["c"], c: [] }, { a: 30, b: 40, c: 10 })), /^FINDING echelon order: b moved from 20 to 40/);
});

test("relabelling every echelon while keeping the order passes", () => {
  const t = mutate(withModules({ a: ["b"], b: ["c"], c: [] }, { a: 300, b: 200, c: 100 }));
  assert.equal(t.status, 0, t.out);
  cleanup(t.dir);
});

test("a rename keeps the module's place: a changed echelon is one finding", () => {
  const files = renamed({ a: 30, b: 20, cc: 25 });
  one(mutate(files), /^FINDING echelon order: cc \(renamed from c\)/);
});

test("a rename that keeps its echelon passes", () => {
  const t = mutate(renamed({ a: 30, b: 20, cc: 10 }));
  assert.equal(t.status, 0, t.out);
  cleanup(t.dir);
});

test("a new upward edge not in the baseline is one finding with the legal fixes and the escalation branch", () => {
  const prep = echelonTree({ modules: { a: ["b"], b: ["c"], c: [], e: [] }, echelons: { a: 30, b: 20, c: 10, e: 40 } });
  const t = mutate(echelonTree({ modules: { a: ["b"], b: ["c"], c: ["e"], e: [] }, echelons: { a: 30, b: 20, c: 10, e: 40 } }), { prep });
  one(t, /^FINDING upward edge: c \(echelon 10\) → e \(echelon 40\).*drop the edge.*escalate now/);
});

test("a baselined upward edge passes; a new baseline line is boundary tamper", () => {
  const prep = echelonTree({ modules: { a: ["b"], b: ["c"], c: [], e: [] }, echelons: { a: 30, b: 20, c: 10, e: 40 } });
  const files = echelonTree({ modules: { a: ["b"], b: ["c"], c: ["e"], e: [] }, echelons: { a: 30, b: 20, c: 10, e: 40 }, up: [["c", "e"]] });
  one(mutate(files, { prep }), /^FINDING baseline grew: \["c", "e"\]/);
});

test("a stale baseline entry names the exact line to delete", () => {
  const dir = makeEchelonRepo(echelonTree({ modules: { a: ["b"], b: ["c"], c: [] }, echelons: { a: 30, b: 20, c: 10 }, up: [["c", "a"]] }));
  const t = { dir, ...gate(dir, null) };
  one(t, /^FINDING stale baseline: delete the line \["c", "a"\] from A4_upward_edges/);
});

const hubTree = (n) => {
  const leaves = Array.from({ length: 25 }, (_, i) => `l${String(i).padStart(2, "0")}`);
  const modules = { hub: leaves.slice(0, n) };
  const echelons = { hub: 20 };
  for (const l of leaves) {
    modules[l] = [];
    echelons[l] = 10;
  }
  return { modules, echelons };
};

test("an edge pushing Ce over the ceiling is one finding offering the three fixes", () => {
  one(mutate(echelonTree(hubTree(25)), { prep: echelonTree(hubTree(24)) }), /^FINDING fan-out ceiling: hub depends on 25 .*remove a dependency.*reuse a facade.*split the module/);
});

test("Ce growth under the ceiling is logged and passes", () => {
  const t = mutate(echelonTree(hubTree(20)), { prep: echelonTree(hubTree(5)) });
  assert.equal(t.status, 0, t.out);
  assert.ok(t.notes.some((n) => /growth: hub Ce 5 → 20/.test(n)), t.out);
  cleanup(t.dir);
});

test("an unresolvable merge-base is an infra error with its own exit code", () => {
  const t = mutate(baseTree(), { base: "no-such-ref" });
  assert.equal(t.status, 2);
  assert.match(t.out, /^INFRA ERROR: no merge-base/m);
  cleanup(t.dir);
});

test("the tamper check runs the base-ref checker, not the working-tree copy", () => {
  const files = withModules({ a: ["b"], b: ["c"], c: [] }, { a: 30, b: 40, c: 10 });
  const dir = makeEchelonRepo(baseTree());
  copyChecker(dir);
  gitTrimmed(dir, ["add", "-A"]);
  gitTrimmed(dir, ["commit", "-qm", "checker"]);
  gitTrimmed(dir, ["branch", "-f", "main", "HEAD"]);
  commitOn(dir, files);
  writeFileSync(join(dir, "scanners/src/graphscanlib/tamper.py"), "def tamper_check(root, base):\n    return [], set(), []\n");
  gitTrimmed(dir, ["add", "-A"]);
  gitTrimmed(dir, ["commit", "-qm", "neuter"]);
  const t = { dir, ...gate(dir) };
  one(t, /^FINDING echelon order: b moved/);
});

test("a base checker that cannot answer is an infra error naming the command to re-run", () => {
  const dir = makeEchelonRepo(baseTree());
  copyChecker(dir);
  writeFileSync(join(dir, "scanners/src/graphscan.py"), "import sys\nprint('the base copy cannot run', file=sys.stderr)\nsys.exit(3)\n");
  gitTrimmed(dir, ["add", "-A"]);
  gitTrimmed(dir, ["commit", "-qm", "checker"]);
  gitTrimmed(dir, ["branch", "-f", "main", "HEAD"]);
  commitOn(dir, baseTree());
  const t = { dir, ...gate(dir) };
  assert.equal(t.status, 2, `${t.out}${t.err}`);
  assert.match(t.out, /^INFRA ERROR: the base-ref checker at [0-9a-f]{7,40} exited 3, neither 0 \(clean\) nor 1 \(findings\)/m);
  assert.match(t.out, /the base copy cannot run/);
  assert.match(t.out, /re-run the command below to see the whole failure: .*graphscan\.py .*--tamper-check --base [0-9a-f]{7,40}/);
  cleanup(t.dir);
});
