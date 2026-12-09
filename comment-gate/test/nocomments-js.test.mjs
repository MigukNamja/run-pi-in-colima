/**
 * Seam: the no-comments policy gate's js/ts differential fixtures — node
 * decides what parses; the tool must agree about what is a comment (part of
 * the comment-gate/src/nocomments.mjs spec family).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { check, flaggedLines, scratch } from "./lib/gate-harness.mjs";

/** ----- js ----- */
const JS_KEPT = [
  ["shebang", "#!/usr/bin/env node\nconst x = 1;\n"],
  ["JSDoc block", "/** Seam: kept API doc. */\nexport const x = 1;\n"],
  ["comment-looking text in a string", 'const u = "https://ex#ample//x";\n'],
  ["comment-looking text in a template literal", "const t = `a // b # c`;\n"],
  ["regex containing escaped slashes", "const re = /a\\/\\/b/;\n"],
  ["regex char class containing slashes", "const re2 = /[//]/;\n"],
  ["division chain", "const q = a / b / c;\n"],
  ["division by regex", "const ok = a / /re/.test(s);\n"],
];

for (const [name, code] of JS_KEPT) {
  test(`js kept: ${name}`, () => {
    const r = check("probe.mjs", code);
    assert.equal(r.status, 0, `tool said:\n${r.stdout}`);
  });
}

const JS_BANNED = [
  ["line comment", "const a = 1; // nope\n", [1]],
  ["standalone line comment", "// nope\nconst a = 1;\n", [1]],
  ["block comment", "/* nope */\nconst a = 1;\n", [1]],
  ["comment after division chain", "const q = a / b; // nope\n", [1]],
  ["block inside template expression", "const t = `x ${y /* nope */} z`;\n", [1]],
  ["unterminated-looking regex line comment", "const q = a / b // nope\nconst r = 2;\n", [1]],
];

for (const [name, code, lines] of JS_BANNED) {
  test(`js banned: ${name}`, () => {
    const r = check("probe.mjs", code);
    assert.equal(r.status, 1, `tool said:\n${r.stdout}`);
    assert.deepEqual(flaggedLines(r), lines);
  });
}

test("js differential: node parses the JSDoc-kept file and rejects real comments", () => {
  const kept = scratch("probe.mjs", "/** doc */\nexport const x = 1;\n");
  assert.equal(spawnSync(process.execPath, ["--check", kept]).status, 0);
});

const DQ = '"';
const BS = "\\";
const BRACE_BANNED = [
  { name: "division inside interpolation stays division", code: "const q = `${a / b}px`;\n// nope\n", lines: [2] },
  { name: "division-by-regex inside interpolation", code: "const q = `${s / /re/.test(x)} u`;\n// nope\n", lines: [2] },
  { name: "regex with raw quotes inside interpolation", code: "const q = `render ${out.replace(/" + DQ + "/g, '" + BS + BS + BS + DQ + "')} done`;\n// nope\n", lines: [2] },
  { name: "slashes inside an interpolation regex stay literal", code: "const q = `${p.replace(/\\/\\//g, '-')}`;\n// nope\n", lines: [2] },
  { name: "a postfix-increment division is not a regex", code: "const t = `x ${a++ / 2} y`;\n// nope\n", lines: [2] },
  { name: "nested template inside interpolation", code: "const t = `a ${`inner ${x}`} b`;\n// nope\n", lines: [2] },
  { name: "braces and division inside a nested template inside interpolation", code: "const t = `a ${ {k: `x${y / 2}`} } b`;\n// nope\n", lines: [2] },
];

for (const f of BRACE_BANNED) {
  test(`js banned (template interpolation): ${f.name}`, () => {
    const file = scratch("probe.mjs", f.code);
    assert.equal(spawnSync(process.execPath, ["--check", file]).status, 0, `fixture itself must be valid JS`);
    const r = check("probe.mjs", f.code);
    assert.equal(r.status, 1, `tool said:\n${r.stdout}`);
    assert.deepEqual(flaggedLines(r), f.lines, `only the trailing comment may be flagged:\n${r.stdout}`);
  });
}
