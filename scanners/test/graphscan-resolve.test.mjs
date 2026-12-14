import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const HARNESS = resolve(import.meta.dirname, "graphscan-resolve-cases.py");

const MODULES = {
  "bin/lib/slice/afkslice.sh": ['AFKSLICE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"', "", 'source "$AFKSLICE_DIR/../secretgate.sh"'],
  "bin/lib/secretgate.sh": ["secretgate_thing()"],
  "bin/report.sh": ['REPORTLIB_DIR="$(cd "${BASH_SOURCE[0]%/*}/lib/reportlib" && pwd)"', "", 'source "$REPORTLIB_DIR/../image/pimirrorlib/stamp.sh"'],
  "bin/lib/image/pimirrorlib/stamp.sh": ["stamp_thing()"],
  "bin/x/owner.sh": ['SUB_DIR="$(cd "${BASH_SOURCE[0]%/*}/sub" && pwd)"', "", 'source "$SUB_DIR/../deep.sh"'],
  "bin/x/deep.sh": ["deep_thing()"],
  "bin/x/brace.sh": ['B_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"', "", 'source "${B_DIR}/deep.sh"'],
  "bin/x/unproven.sh": ['FOO="$(pwd)/whatever"', "", 'source "$FOO/../deep.sh"'],
  "bin/x/conflict.sh": ['C_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"', 'C_DIR="$(cd "${BASH_SOURCE[0]%/*}/sub" && pwd)"', "", 'source "$C_DIR/../deep.sh"'],
  "bin/x/late.sh": ['source "$L_DIR/../deep.sh"', 'L_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"'],
  "bin/x/escape.sh": ['E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"', "", 'source "$E_DIR/../../../../out.sh"'],
  "bin/lib/b.sh": ["b_thing()"],
  "bin/legacy.sh": ['source "$SCRIPT_DIR/lib/b.sh"'],
  "bin/tui.sh": ["source bin/lib/advisorstage.sh"],
  "bin/lib/advisorstage.sh": ["advisorstage_thing()"],
};

const CASES = [
  { line: "bin/lib/slice/afkslice.sh:3", token: '"$AFKSLICE_DIR/../secretgate.sh"', expect: "secretgate", why: "a $DIR assignment is the module's own directory, so ../secretgate.sh is bin/lib/secretgate.sh" },
  { line: "bin/report.sh:3", token: '"$REPORTLIB_DIR/../image/pimirrorlib/stamp.sh"', expect: "stamp", why: "the ${BASH_SOURCE[0]%/*}/SUB shape is proved against the assignment, not the sourcing file's directory" },
  { line: "bin/x/owner.sh:3", token: '"$SUB_DIR/../deep.sh"', expect: "deep", why: "a base one level down resolves through the assignment; joining against bin/x/ would answer nothing" },
  { line: "bin/x/brace.sh:3", token: '"${B_DIR}/deep.sh"', expect: "deep", why: "the ${VAR} brace form is the same rule as $VAR" },
  { line: "bin/x/unproven.sh:3", token: '"$FOO/../deep.sh"', expect: null, why: 'FOO="$(pwd)/whatever" proves no directory, so the token falls back to the strip rule and reaches nothing' },
  { line: "bin/x/conflict.sh:4", token: '"$C_DIR/../deep.sh"', expect: null, why: "a variable assigned two directories proves neither" },
  { line: "bin/x/late.sh:1", token: '"$L_DIR/../deep.sh"', expect: null, why: "L_DIR is assigned after the line that sources it, so it is not set when the line runs" },
  { line: "bin/x/escape.sh:3", token: '"$E_DIR/../../../../out.sh"', expect: null, why: "a token that walks out of the tree names no module" },
  { line: "bin/legacy.sh:1", token: '"$SCRIPT_DIR/lib/b.sh"', expect: "b", why: "an unproven variable keeps the strip-and-suffix rule this resolver always had" },
  { line: "bin/tui.sh:1", token: "bin/lib/advisorstage.sh", expect: "advisorstage", why: "a repo-root-relative token carries no variable and is untouched" },
];

function resolveCases() {
  assert.ok(existsSync(HARNESS), `the case harness ${HARNESS} is gone — the variable rule has no executable proof left`);
  const r = spawnSync("python3", [HARNESS], { cwd: REPO, encoding: "utf8", input: JSON.stringify({ modules: MODULES, cases: CASES }) });
  assert.equal(r.status, 0, `the resolver case harness failed: ${r.stderr}`);
  return JSON.parse(r.stdout).results;
}

test("#2068 a relative token resolves only where the variable's own assignment proves the base", () => {
  const results = resolveCases();
  assert.deepEqual(
    Object.keys(results).sort(),
    CASES.map((c) => c.line).sort(),
    "the harness answered for a different set of lines than the suite asked about",
  );
  for (const c of CASES) {
    assert.equal(results[c.line], c.expect, `${c.line} (${c.why}) — the resolver answered ${JSON.stringify(results[c.line])}`);
  }
});

test("#2068 the discriminating cases really discriminate — a guessed base answers differently", () => {
  const results = resolveCases();
  assert.equal(results["bin/x/owner.sh:3"], "deep", "a base joined against the sourcing file's own directory instead of the assignment would answer null here");
  assert.equal(results["bin/x/late.sh:1"], null, "an assignment after the source line must not prove the variable");
  assert.equal(results["bin/x/conflict.sh:4"], null, "two assignments must not pick a winner");
});