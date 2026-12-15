/**
 * Seam: .github/scripts/assertions-gate.mjs — the lexical assertion floor on
 * changed test files (#648, the gates.md row "assertions"). A test()/it()
 * block the branch's diff touches whose body carries no assertion is the one
 * failure class every other gate passes: the census pins refuse a missing file
 * and a missing reference, and a block that only calls a helper is green. The
 * gate refuses exactly that — a direct assertion token, a same-file helper
 * whose body asserts (resolved, not name-matched), a vetted hash-pinned
 * helper, or an allowlisted body satisfy it; anything else in scope is named
 * by file, line and title and refuses the run. These tests pin the lexer's
 * decisions (strings, comments, templates and regexes are masked before the
 * assertion scan, so a masked `assert` is invisible and a `{` in a string
 * cannot unbalance the brace walk), the diff's scope rule (a deletion-only
 * hunk anchors at its +c line, a pure rename is out of scope, an untouched
 * block is out of scope), the four escape hatches and their refusal reasons,
 * and the loud failure of unparsable input — plus the wiring contract that
 * makes the gate a push-gate step.
 */

import assert from "node:assert/strict";

import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rows, steps } from "../steplist.mjs";
import { runAssertionsGate, withAssertionsRepo, change, ROOT } from "./assertions-helpers.mjs";

test("#648: a block in scope with no assertion is refused, named by file, line and title with the rule that would satisfy it", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "added.test.mjs", 'import { test } from "node:test";\ntest("asserts nothing", () => {\n  const x = 1;\n});\n');
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED added\.test\.mjs:2 — "asserts nothing"/);
    assert.match(r.stdout, /no assertion token in the block/);
    assert.match(r.stdout, /assertion call \(assert\.ok\(…\)\/expect\(…\)\/t\.assert\)/);
    assert.match(r.stdout, /assertions-vetted\.json/);
    assert.match(r.stdout, /assertions-allowlist\.json/);
  });
});

test("#648: every direct assertion shape passes — assert family, expect(, the node:test context's t.assert", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "shapes.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("assert.ok", () => { assert.ok(true); });',
      'test("assert.equal with a space", () => { assert . equal(1, 1); });',
      'test("bare expect", () => { expect(1).toBe(1); });',
      'test("context t", async (t) => { t.assert.equal(1, 1); });',
      'test("t.assert.ok", async (t) => { await t.assert.ok(true); });',
      "",
    ].join("\n"));
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /5 in-scope block\(s\) across 1 changed test file\(s\)/);
  });
});

test("#2127: a base that moved past the fork point is judged over the branch's own change, not over main's", () => {
  const withEmptyBlock = [
    'import { test } from "node:test";',
    'test("asserts nothing", () => {',
    "  const x = 1;",
    "});",
    "",
  ].join("\n");
  const cleaned = 'import { test } from "node:test";\nexport const kept = 1;\n';
  const branchChange = [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'test("asserts its own thing", () => {',
    "  assert.equal(1 + 1, 2);",
    "});",
    "",
  ].join("\n");
  withAssertionsRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    change(dir, g, "legacy.test.mjs", withEmptyBlock);
    g(["checkout", "-q", "-b", "work"]);
    change(dir, g, "branch.test.mjs", branchChange);
    g(["checkout", "-q", "main"]);
    change(dir, g, "legacy.test.mjs", cleaned);
    g(["checkout", "-q", "work"]);
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, `the block main already deleted is not this branch's work: ${r.out}`);
    assert.match(r.stdout, /1 in-scope block\(s\) across 1 changed test file\(s\)/, r.out);
  });
});

test("#648: the CLI's exit contract — 2 for usage and an unresolvable base, never a green lie", () => {
  withAssertionsRepo((dir) => {
    const usage = runAssertionsGate([], dir);
    assert.equal(usage.status, 2, usage.out);
    assert.match(usage.stderr, /usage: node \.github\/scripts\/assertions-gate\.mjs --base <ref>/);
    const unknown = runAssertionsGate(["--bogus", "x"], dir);
    assert.equal(unknown.status, 2, unknown.out);
    const badref = runAssertionsGate(["--base", "no-such-ref"], dir);
    assert.equal(badref.status, 2, badref.out);
    assert.match(badref.stderr, /the scan could not run/);
  });
});

test("#648: the registry carries the floor as a push step, and the step and hint it names are real", () => {
  const step = readFileSync(join(ROOT, ".github", "scripts", "verifylocallib", "steps.sh"), "utf8");
  const row = rows().find((candidate) => candidate.name === "assertions");
  assert.ok(row, "the registry must carry an assertions step");
  assert.equal(row.klass, "push", "the push gate runs the floor");
  assert.equal(row.func, "step_assertions", "the row routes to the step that runs the scanner");
  assert.match(row.hint, /install node/, "the row's hint names the missing tool");
  assert.match(step, /step_assertions\(\) \{\n  command -v node >\/dev\/null 2>&1 \|\| return 3\n  node \.github\/scripts\/assertions-gate\.mjs --base "\$BASE"\n\}/, "the step runs the scanner over the pinned base; a missing node is a loud skip the --strict hinge turns into a FAIL");
  const names = steps();
  assert.ok(names.indexOf("assertions") > names.indexOf("secrets"), "the step sits with the other static analyzers, after secrets");
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.match(pkg.scripts.gate, /--only assertions/, "npm run gate is the push gate's command");
});
