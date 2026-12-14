import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CONVERTER = resolve(import.meta.dirname, "..", "..", "..", "harness", "lib", "v8tolcov.mjs");

const SOURCE = "export function covered(n) {\n  return n + 1;\n}\n\nexport function uncovered(n) {\n  return n + 2;\n}\n";
const SUITE = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { covered } from './mod.mjs';\ntest('covered', () => { assert.equal(covered(1), 2); });\n";

function capture(tree) {
  const v8 = join(tree, "v8");
  const out = join(tree, "cov");
  mkdirSync(out, { recursive: true });
  const env = { ...process.env, NODE_V8_COVERAGE: v8 };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--test", "mod.test.mjs"], { cwd: tree, env, encoding: "utf8" });
  assert.equal(run.status, 0, `the capture run records coverage for ${JSON.stringify(join(tree, "mod.mjs"))}, and a failing run leaves a dump that measures nothing — it exited ${String(run.status)} and said ${JSON.stringify((run.stderr || run.stdout || "").slice(-400))}`);
  return { v8, out };
}

test("a capture whose paths are resolved still matches a --root that carries the unresolved symlink", () => {
  const real = mkdtempSync(join(tmpdir(), "v8root-real-"));
  const aliasHome = mkdtempSync(join(tmpdir(), "v8root-alias-"));
  try {
    writeFileSync(join(real, "mod.mjs"), SOURCE);
    writeFileSync(join(real, "mod.test.mjs"), SUITE);
    const alias = join(aliasHome, "tree");
    symlinkSync(real, alias, "dir");
    const { v8, out } = capture(real);
    const conv = spawnSync(process.execPath, [CONVERTER, "--v8", v8, "--out", out, "--root", alias], { encoding: "utf8" });
    assert.equal(conv.status, 0, `the converter reads the tree through the root it was handed, and ${JSON.stringify(alias)} is the same directory the capture recorded under its resolved name — it exited ${String(conv.status)} and said ${JSON.stringify((conv.stderr || "").slice(-400))}`);
    const lcov = readFileSync(join(out, "js-lcov.info"), "utf8");
    assert.match(lcov, /^SF:mod\.mjs$/m, `the converted record must name the measured source, and a capture whose resolved paths are not matched against an unresolved --root is dropped silently — the converter exits 0 and writes a record with no SF: line, so the coverage gate reads a tree it never measured. The lcov was ${JSON.stringify(lcov)}`);
    assert.doesNotMatch(lcov, /^LH:0$/m, `the record must carry the lines it measured, and an all-zero hit count is the same silent drop wearing a different label — the lcov was ${JSON.stringify(lcov)}`);
  } finally {
    rmSync(real, { recursive: true, force: true });
    rmSync(aliasHome, { recursive: true, force: true });
  }
});

test("the plain root, with no symlink in its path, still measures the same tree", () => {
  const real = mkdtempSync(join(tmpdir(), "v8root-plain-"));
  try {
    writeFileSync(join(real, "mod.mjs"), SOURCE);
    writeFileSync(join(real, "mod.test.mjs"), SUITE);
    const { v8, out } = capture(real);
    const conv = spawnSync(process.execPath, [CONVERTER, "--v8", v8, "--out", out, "--root", real], { encoding: "utf8" });
    assert.equal(conv.status, 0, `the converter reads the tree through the root it was handed, and ${JSON.stringify(real)} needed no resolution — it exited ${String(conv.status)} and said ${JSON.stringify((conv.stderr || "").slice(-400))}`);
    const lcov = readFileSync(join(out, "js-lcov.info"), "utf8");
    assert.match(lcov, /^SF:mod\.mjs$/m, `the converted record must name the measured source, and the unresolved case passing while this one fails would mean the fix moved the defect rather than removing it. The lcov was ${JSON.stringify(lcov)}`);
    assert.match(lcov, /^DA:6,0$/m, `the planted uncovered line must survive conversion as a zero-hit row, because that row is what the coverage gate refuses on — the lcov was ${JSON.stringify(lcov)}`);
  } finally {
    rmSync(real, { recursive: true, force: true });
  }
});
