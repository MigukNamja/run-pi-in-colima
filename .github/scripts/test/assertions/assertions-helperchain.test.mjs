import assert from "node:assert/strict";

import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { maskJs, extractBlocks, helperAsserts, helperCallsIn } from "../../../../.github/scripts/assertions-gate.mjs";
import { runAssertionsGate, withAssertionsRepo, change } from "./assertions-helpers.mjs";

test("#648: a helper exemption resolves, it does not name-match — the chain to the assertion is the verdict", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "helper.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      "function assertRowServed(row) {",
      "  assert.equal(row.status, 200);",
      "}",
      'test("the documented row is served", () => {',
      "  assertRowServed({ status: 200 });",
      "});",
      "",
    ].join("\n"));
    const masked = maskJs(readFileSync(join(dir, "helper.test.mjs"), "utf8"));
    const block = extractBlocks(masked, readFileSync(join(dir, "helper.test.mjs"), "utf8"))[0];
    const chain = helperAsserts(helperCallsIn(masked.slice(block.startIdx, block.endIdx)), masked, 0, new Set());
    assert.deepEqual(chain, ["assertRowServed"], "the verdict names the helper that carries the assertion");
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
  });
});

test("#648: a helper whose body asserts nothing is refused by name — a no-op helper satisfies nothing", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "noop.test.mjs", [
      'import { test } from "node:test";',
      "function assertRowServed(row) {",
      "  row.served = true;",
      "}",
      'test("the documented row is served", () => {',
      "  assertRowServed({});",
      "});",
      "",
    ].join("\n"));
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED noop\.test\.mjs:5/);
    assert.match(r.stdout, /its call\(s\) assertRowServed resolve to no assertion in this file/);
  });
});
