import assert from "node:assert/strict";

import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseHunks } from "../../../../.github/scripts/assertions-gate.mjs";
import { runAssertionsGate, withAssertionsRepo, change } from "./assertions-helpers.mjs";

test("#648: a pre-existing assertion-free block the diff does not touch stays out of scope", () => {
  withAssertionsRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    change(dir, g, "mixed.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("covered", () => {',
      "  assert.ok(true);",
      "});",
      'test("bare from the start", () => {',
      "  const x = 1;",
      "});",
      "",
    ].join("\n"));
    g(["checkout", "-q", "-b", "clean"]);
    change(dir, g, "mixed.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("covered", () => {',
      "  assert.ok(true);",
      "});",
      'test("bare from the start", () => {',
      "  const x = 1;",
      "});",
      'test("newly covered", () => {',
      "  assert.equal(2, 2);",
      "});",
      "",
    ].join("\n"));
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /1 in-scope block\(s\) across 1 changed test file\(s\)/);
  });
});

test("#648: an assertion-free block outside *.test.mjs is nobody's refusal", () => {
  withAssertionsRepo((dir, g) => {
    change(dir, g, "src/plain.mjs", 'import { test } from "node:test";\ntest("asserts nothing", () => {\n  const x = 1;\n});\n');
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /0 in-scope block\(s\) across 0 changed test file\(s\), no flagged block/);
  });
});

test("#648: deleting a block's only assertion is in scope — the deletion-only hunk anchors at its +c line", () => {
  withAssertionsRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    change(dir, g, "delete.test.mjs", [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'test("keeps its assertion", () => {',
      "  const x = 1;",
      "  assert.equal(x, 1);",
      "});",
      "",
    ].join("\n"));
    g(["checkout", "-q", "-b", "strip"]);
    writeFileSync(join(dir, "delete.test.mjs"), 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("keeps its assertion", () => {\n  const x = 1;\n});\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "strip the assertion"]);
    const diff = spawnSync("git", ["diff", "-U0", "--no-color", "-M", "main..HEAD", "--", "delete.test.mjs"], { cwd: dir, encoding: "utf8" }).stdout;
    assert.match(diff, /\+4,0 @@/, "the strip is a deletion-only hunk (d = 0)");
    const hunks = parseHunks(diff).get("delete.test.mjs").hunks;
    assert.deepEqual(hunks, [{ c: 4, d: 0 }], "the anchor is the +c line of the deletion-only hunk");
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /REFUSED delete\.test\.mjs:3 — "keeps its assertion"/);
  });
});

test("#648: a pure rename carries no content hunks and is out of scope; a moved block with edits is judged", () => {
  withAssertionsRepo((dir, g) => {
    g(["checkout", "-q", "main"]);
    change(dir, g, "renamed.test.mjs", 'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("covered", () => {\n  assert.ok(true);\n});\n');
    g(["checkout", "-q", "-b", "renamer"]);
    g(["mv", "renamed.test.mjs", "moved.test.mjs"]);
    g(["commit", "-q", "-m", "rename only"]);
    const diff = spawnSync("git", ["diff", "-U0", "--no-color", "-M", "main..HEAD"], { cwd: dir, encoding: "utf8" }).stdout;
    const files = parseHunks(diff);
    assert.deepEqual(files.get("moved.test.mjs").hunks, [], "a pure rename emits no hunks under -M");
    const r = runAssertionsGate(["--base", "main"], dir);
    assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /0 in-scope block\(s\)/);
    g(["mv", "moved.test.mjs", "moved2.test.mjs"]);
    writeFileSync(join(dir, "moved2.test.mjs"), 'import { test } from "node:test";\ntest("covered", () => {\n  const x = 1;\n});\n');
    g(["add", "-A"]);
    g(["commit", "-q", "-m", "rename and strip"]);
    const stripped = runAssertionsGate(["--base", "main"], dir);
    assert.equal(stripped.status, 1, stripped.out);
    assert.match(stripped.stdout, /REFUSED moved2\.test\.mjs:2/);
  });
});
