/**
 * Seam: .github/scripts/paddinggate.mjs — the padding floor on added source
 * lines: an assertion that can never fail is refused, by rule, on the line that
 * adds it; a real assertion, a fixture's own text inside a literal, a test file
 * and a line the diff does not add all pass; the table is read from the tree
 * and nowhere else (#2006).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { TABLE_PATH, loadPatterns, paddedLines } from "../paddinggate.mjs";

const SCRIPT = join(import.meta.dirname, "..", "paddinggate.mjs");
const BAD_TABLE = ".github/scripts/test/fixtures/padding-bad-regex.json";
const CLEAN = "export function half(n) {\n  if (n < 0) throw new RangeError(\"neg\");\n  return n / 2;\n}\n";
const REAL = "export function first(items) {\n  assert.ok(items.length > 0, \"empty\");\n  return items[0];\n}\n";

function put(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function scenario(before, after) {
  const dir = mkdtempSync(join(tmpdir(), "paddinggate-"));
  const git = (...a) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "commit.gpgsign", "false");
  put(dir, before);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "feature");
  put(dir, after);
  git("add", "-A");
  git("commit", "-q", "-m", "change");
  return dir;
}

const run = (dir, extra = []) =>
  spawnSync("node", [SCRIPT, "--base", "main", "--head", "HEAD", ...extra], { cwd: dir, encoding: "utf8" });

test("#2006: a change whose assertions check something passes and says how much it judged", () => {
  const dir = scenario({ "src/a.mjs": CLEAN }, { "src/b.mjs": REAL });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /1 changed source file\(s\) judged, no padded assertion/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const PADDINGS = [
  ["assert.ok(true)", "constant-truth-assertion"],
  ["assert(1)", "constant-truth-assertion"],
  ["console.assert(true, \"always\")", "constant-truth-assertion"],
  ["console.assert(!0)", "constant-truth-assertion"],
  ["assert(1 === 1)", "tautological-subject-assertion"],
  ["assert(total === total)", "tautological-subject-assertion"],
  ["assert(1 + 1 === 2)", "constant-arithmetic-assertion"],
  ["assert.equal(1, 1)", "constant-operand-assertion"],
  ["assert.strictEqual(false, false)", "constant-operand-assertion"],
  ["assert.deepEqual(total, total)", "self-operand-assertion"],
];

for (const [line, rule] of PADDINGS) {
  test(`#2006: "${line}" is refused by name, on its own line`, () => {
    const dir = scenario({ "src/a.mjs": CLEAN }, { "src/b.mjs": `export function pad(x) {\n  ${line};\n  return x;\n}\n` });
    try {
      const r = run(dir);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, new RegExp(`padding: REFUSED src/b\\.mjs:2 — ${rule}\\n`));
      assert.match(r.stdout, /1 padded assertion\(s\) across 1 changed source file\(s\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("#2006: an assertion split across lines is refused at the line that opens it", () => {
  const dir = scenario({ "src/a.mjs": CLEAN }, { "src/b.mjs": "export function pad(x) {\n  assert(\n    true,\n    \"always\"\n  );\n  return x;\n}\n" });
  try {
    const r = run(dir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /padding: REFUSED src\/b\.mjs:2 — constant-truth-assertion\n/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2006: a call wider than the scan window is still refused at the line that opens it", () => {
  const args = Array.from({ length: 14 }, (_, n) => `    "arg${n}",`).join("\n");
  const wide = `export function pad(x) {\n  assert(\n    true,\n${args}\n  );\n  return x;\n}\n`;
  assert.deepEqual(paddedLines(wide, loadPatterns(TABLE_PATH)).map((f) => [f.line, f.rule]), [[2, "constant-truth-assertion"]]);
});

test("#2006: a changed file its lexer cannot mask is a refusal, never a pass", () => {
  const broken = "export function broken(x) {\n  const note = \"unclosed;\n  assert.ok(note);\n  return [x, note];\n}\n";
  const dir = scenario({ "src/a.mjs": CLEAN }, { "src/b.mjs": broken });
  try {
    const r = run(dir);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /src\/b\.mjs cannot be masked/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2006: the same text inside a string or a template is a fixture, not padding", () => {
  const body = [
    "export const sample = \"assert.ok(true);\";",
    "export const templated = `console.assert(true, 1)`;",
    `export function pad(x) {\n  return x;\n}\n`,
    "export function first(items) {\n  assert.ok(\n    items.length > 0,\n    \"empty\"\n  );\n  return items[0];\n}\n",
  ].join("\n");
  const dir = scenario({ "src/a.mjs": CLEAN }, { "src/b.mjs": body });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2006: a test file, a test/ or fixtures/ path and a deleted file are out of scope", () => {
  const dir = scenario(
    { "src/a.mjs": CLEAN, "test/old.mjs": "assert.ok(true);\n" },
    { "src/x.test.mjs": "assert.ok(true);\n", "test/new.mjs": "assert.ok(true);\n", "harness/fixtures/gen.mjs": "assert.equal(1, 1);\n" },
  );
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /0 changed source file\(s\) judged/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2006: a padded line after a multi-line template is named on its own line, not the template's", () => {
  const body = "export function late(n) {\n  const note = `line one\nline two\nline three`;\n  console.assert(true);\n  return [n, note];\n}\n";
  const dir = scenario({ "src/a.mjs": CLEAN }, { "src/b.mjs": body });
  try {
    const r = run(dir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /padding: REFUSED src\/b\.mjs:5 — constant-truth-assertion/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2006: a base that advanced past the fork point cannot make this change answer for its lines", () => {
  const dir = scenario({ "src/a.mjs": CLEAN, "src/gone.mjs": CLEAN }, { "src/b.mjs": REAL });
  try {
    const git = (...a) => {
      const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    git("checkout", "-q", "main");
    rmSync(join(dir, "src", "gone.mjs"));
    rmSync(join(dir, "src", "a.mjs"));
    git("add", "-A");
    git("commit", "-q", "-m", "main moves on");
    git("checkout", "-q", "feature");
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /1 changed source file\(s\) judged/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2006: padding already in the base commit and not re-added by the diff is not this change's", () => {
  const dir = scenario({ "src/a.mjs": "export function pad(x) {\n  assert.ok(true);\n  return x;\n}\n" }, { "src/b.mjs": REAL });
  try {
    assert.equal(run(dir).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2006: the gate refuses to guess — an unknown flag, no --base, an unresolvable ref, a table it cannot read", () => {
  const dir = scenario({ "src/a.mjs": CLEAN }, { "src/b.mjs": REAL });
  try {
    assert.equal(run(dir, ["--bogus"]).status, 2);
    const noBase = spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });
    assert.equal(noBase.status, 2);
    assert.match(noBase.stderr, /--base <ref>/);
    assert.equal(run(dir, ["--base", "nope"]).status, 2);
    assert.throws(() => loadPatterns("/etc/passwd"), /inside the repository/);
    assert.throws(() => loadPatterns("../../etc/passwd"), /inside the repository/);
    assert.throws(() => loadPatterns("package.json"), /non-empty patterns array/);
    assert.throws(() => loadPatterns("README.md"), /README\.md cannot be read as JSON/);
    assert.throws(() => loadPatterns(BAD_TABLE), /the uncompilable pattern is not a valid regular expression/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#2006: the shipped table names every rule it carries and explains each one", () => {
  const patterns = loadPatterns(TABLE_PATH);
  assert.ok(patterns.length >= 4, `the table carries ${patterns.length} rules`);
  for (const p of patterns) {
    assert.match(p.rule, /^[a-z-]+$/);
    assert.ok(p.why.length > 40, `${p.rule} carries no explanation`);
    assert.doesNotThrow(() => new RegExp(p.pattern));
  }
  const self = patterns.find((p) => p.rule === "self-operand-assertion");
  assert.deepEqual(paddedLines('assert.equal(x, x);\nassert.ok(v > 0);\n', patterns), [
    { line: 1, rule: "self-operand-assertion", why: self.why, text: "assert.equal(x, x);" },
  ]);
});