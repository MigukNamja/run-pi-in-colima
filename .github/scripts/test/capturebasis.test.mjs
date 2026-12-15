import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const SYNC_DIR = join(ROOT, "afk-run", "src");
const afksyncFiles = [join(SYNC_DIR, "afksync.mjs"), ...readdirSync(join(SYNC_DIR, "afksync")).map((f) => join(SYNC_DIR, "afksync", f))];
const afksyncSrc = afksyncFiles.map((f) => readFileSync(f, "utf8")).join("\n");
const convSrc = readFileSync(join(ROOT, "harness", "lib", "v8tolcov.mjs"), "utf8");
const DUMP_ALIAS = convSrc.match(/const DUMP_ALIAS = "([^"]+)"/)[1];

test("the converter's dump alias is one constant, and the strip is guarded", () => {
  const m = convSrc.match(/const DUMP_ALIAS = "([^"]+)"/);
  assert.ok(m, "v8tolcov names the alias");
  assert.match(convSrc, /!absPath\.startsWith\(ROOT \+ sep\) && absPath\.startsWith\(DUMP_ALIAS \+ sep\)/, "the strip is guarded: a path already under ROOT (sandbox and worktree runs sit under the alias) must attribute directly, never re-prefixed");
});

test("afksync sets the capture env workdir-relative and bounds the conversion", () => {
  assert.match(afksyncSrc, /NODE_V8_COVERAGE = "coverage\/v8"/, "relative value: resolves against the worktree cwd in every rung");
  assert.doesNotMatch(afksyncSrc, /join\(wt, "coverage", "v8"\)/, "the absolute worktree join is gone — it never survived the docker env allowlist");
  assert.match(afksyncSrc, /"--min-files", "\d+"/, "the boundary's conversion carries a degenerate-capture floor");
});

function fixtureTree() {
  const root = mkdtempSync(join(tmpdir(), "capturebasis-"));
  const src = "export function add(a, b) {\n  return a + b;\n}\n";
  mkdirSync(join(root, "herdr", "src"), { recursive: true });
  writeFileSync(join(root, "herdr", "src", "tiny.mjs"), src);
  const v8 = join(root, "coverage", "v8");
  mkdirSync(v8, { recursive: true });
  writeFileSync(
    join(v8, "dump.json"),
    JSON.stringify({
      result: [
        {
          url: `file://${DUMP_ALIAS}/herdr/src/tiny.mjs`,
          functions: [{ functionName: "", ranges: [{ startOffset: 0, endOffset: src.length, count: 1 }], isBlockCoverage: false }],
        },
      ],
    }),
  );
  return { root, v8 };
}

test("dumps written inside the container attribute to the tree through the alias prefix", () => {
  const { root, v8 } = fixtureTree();
  const out = join(root, "coverage", "out");
  mkdirSync(out, { recursive: true });
  try {
    const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root], {
      encoding: "utf8",
      cwd: ROOT,
    });
    assert.equal(r.status, 0, `converter failed: ${r.stderr}`);
    const lcov = readFileSync(join(out, "js-lcov.info"), "utf8");
    assert.match(lcov, /SF:herdr\/src\/tiny\.mjs/, `the alias-prefixed URL must map to the tracked path, got:\n${lcov}`);
    assert.match(lcov, /DA:2,1/, "the covered line is measured");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a near-copy one newline longer contributes no line past the tracked file", () => {
  const { root, v8 } = fixtureTree();
  const copyDir = mkdtempSync(join(tmpdir(), "v8copy-"));
  const tracked = readFileSync(join(root, "herdr", "src", "tiny.mjs"), "utf8");
  writeFileSync(join(copyDir, "tiny.mjs"), `${tracked}\n`);
  const out = join(root, "coverage", "out");
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(v8, "dump.json"),
    JSON.stringify({ result: [{ url: `file://${join(copyDir, "tiny.mjs")}`, functions: [{ functionName: "", ranges: [{ startOffset: 0, endOffset: tracked.length + 1, count: 1 }], isBlockCoverage: false }] }] }),
  );
  try {
    const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root], { encoding: "utf8", cwd: ROOT });
    assert.equal(r.status, 0, `converter failed: ${r.stderr}`);
    const lcov = readFileSync(join(out, "js-lcov.info"), "utf8");
    assert.match(lcov, /SF:herdr\/src\/tiny\.mjs/, "the near-copy attributes to its tracked twin by basename");
    assert.match(lcov, /DA:3,1/, "the tracked file's own last line stays measured");
    assert.doesNotMatch(lcov, /DA:4,/, "no line past the tracked file may be recorded — a copy's extra newline is not a line of this tree (it is what #663's key-verify refused)");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(copyDir, { recursive: true, force: true });
  }
});

test("a capture under the floor refuses at the converter and records nothing", () => {
  const { root, v8 } = fixtureTree();
  try {
    const out = join(root, "coverage", "out");
    const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root, "--min-files", "2"], {
      encoding: "utf8",
      cwd: ROOT,
    });
    assert.equal(r.status, 3, `a degenerate capture must exit 3, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /degenerate capture: 1 measured file\(s\) < floor 2/);
    assert.equal(existsSync(join(out, "js-lcov.info")), false, "no lcov is written for a degenerate capture — nothing to record");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
