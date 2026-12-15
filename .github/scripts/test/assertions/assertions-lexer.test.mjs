import assert from "node:assert/strict";

import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { maskJs, assertBalanced, UnparsableError } from "../../../../.github/scripts/assertions-gate.mjs";
import { runAssertionsGate, withAssertionsRepo, change } from "./assertions-helpers.mjs";

test("#648: an assertion spelled only inside a comment or a string is a refusal, not a pass", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "masked.test.mjs", [
      'import { test } from "node:test";',
      'test("asserts nothing", () => {',
      "  // assert.ok(true);",
      '  const s = "assert.equal(1, 1)";',
      "  /* expect(1).toBe(1) */",
      "  const msg = `t.assert.ok(x)`;",
      "  const x = 1;",
      "});",
      "",
    ].join("\n"));
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED masked\.test\.mjs:2/);
  });
});

test("#648: nested and awaited blocks are blocks — an uncovered nested block is refused, a covered one passes", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "nested.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'await test("outer", async () => {',
      "  assert.ok(true);",
      '  await test("inner covered", async () => {',
      "    assert.ok(true);",
      "  });",
      "});",
      "",
    ].join("\n"));
    const covered = runAssertionsGate(["--base", "main"], dir);
    assert.equal(covered.status, 0, covered.out);
    assert.match(covered.stdout, /2 in-scope block\(s\) across 1 changed test file\(s\)/);
    change(dir, g, "nested2.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'await test("outer", async () => {',
      "  assert.ok(true);",
      '  await test("inner bare", () => {',
      "    const x = 1;",
      "  });",
      "});",
      "",
    ].join("\n"));
    const bare = runAssertionsGate(["--base", "main"], dir);
    assert.equal(bare.status, 1, bare.out);
    assert.match(bare.stdout, /REFUSED nested2\.test\.mjs:5 — "inner bare"/);
  });
});

test("#648: a brace or paren inside a string cannot unbalance the block walk", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "braces.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("braces in strings", () => {',
      '  const s = "{ ( } ) [ ]";',
      "  const t = `template ${`nested`} brace } {`;",
      "  const re = /[)}{]/;",
      "  assert.ok(s && t && re);",
      "});",
      "",
    ].join("\n"));
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
  });
});

test("#648: unparsable input fails loudly — an unbalanced file is a refusal that names the line, never a pass", () => {
  withAssertionsRepo((dir, g) => {
    assert.throws(() => maskJs('const s = "unclosed;\nconst x = 1;\n'), UnparsableError, "an unterminated string is refused at its line, not silently lexed");
    assert.throws(() => assertBalanced(maskJs('const a = (1 + 2;\n')), UnparsableError, "an unbalanced paren is refused");
    change(dir, g, "broken.test.mjs", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("unbalanced", () => {\n  assert.ok((1;\n});\n');
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /UNPARSABLE broken\.test\.mjs:\d+/);
    assert.ok(!/no flagged block/.test(r.stdout), "an unparsable file is never reported as a clean scan");
    const text = readFileSync(join(dir, "broken.test.mjs"), "utf8");
    assert.throws(() => assertBalanced(maskJs(text)), UnparsableError, "the unbalance survives masking — a regex cannot hide it");
  });
});
