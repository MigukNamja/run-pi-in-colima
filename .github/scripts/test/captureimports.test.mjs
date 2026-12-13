import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { staticSpecs } from "../../../harness/lib/captureimports.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const REPLY = "export function r() {\n  return 1;\n}\n";

test("#696 a static specifier is read from code, never from a comment, a string or a regex literal", () => {
  const src = [
    '// import { gone } from "./commented.mjs";',
    '/* export * from "./block.mjs"; */',
    'export const says = \'import x from "./quoted.mjs"\';',
    "export const tpl = `from './template.mjs'`;",
    'const re = /from "\\.\\/regex\\.mjs"/;',
    'import { real } from "./real.mjs";',
    "export function boot() {\n  return [says, tpl, re, real];\n}\n",
  ].join("\n");
  const specs = staticSpecs(src).filter((s) => s.kind === "static").map((s) => s.spec);
  assert.deepEqual(specs, ["./real.mjs"], "only the import statement is a load edge");
});

test("#696 multiline imports, bare imports, re-exports and require all name their target", () => {
  const src = [
    "import {",
    "  a,",
    "  b,",
    '} from "./multi.mjs";',
    'import "./bare.mjs";',
    'export * from "./star.mjs";',
    'export { c } from "./named.mjs";',
    'const r = require("./legacy.mjs");',
    "export const n = [a, b, c, r];\n",
  ].join("\n");
  const specs = staticSpecs(src).map((s) => s.spec);
  assert.deepEqual(
    specs,
    ["./multi.mjs", "./bare.mjs", "./star.mjs", "./named.mjs", "./legacy.mjs"],
  );
  assert.equal(staticSpecs('import("./dyn.mjs");').find((s) => s.spec === "./dyn.mjs").kind, "dynamic", "a dynamic import is not an unconditional load");
});

function gapHits(files, measured) {
  const root = mkdtempSync(join(tmpdir(), "capturetok-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      const abs = join(root, ...rel.split("/"));
      mkdirSync(join(abs, ".."), { recursive: true });
      writeFileSync(abs, text);
    }
    const out = join(root, "out");
    const v8 = join(root, "v8");
    mkdirSync(out, { recursive: true });
    mkdirSync(v8, { recursive: true });
    const result = measured.map((rel) => ({
      url: `file://${join(root, ...rel.split("/"))}`,
      functions: [{ functionName: "", ranges: [{ startOffset: 0, endOffset: files[rel].length, count: 1 }], isBlockCoverage: false }],
    }));
    writeFileSync(join(v8, "a.json"), JSON.stringify({ result }));
    return spawnSync(
      process.execPath,
      [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root, "--strict"],
      { encoding: "utf8", cwd: ROOT },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("#696 a measured file that yields no lcov row refuses under --strict instead of vanishing", () => {
  const root = mkdtempSync(join(tmpdir(), "capturenorows-"));
  try {
    mkdirSync(join(root, "herdr", "src"), { recursive: true });
    writeFileSync(join(root, "herdr", "src", "empty.mjs"), "export const x = 1;\n");
    const v8 = join(root, "coverage", "v8");
    mkdirSync(v8, { recursive: true });
    writeFileSync(join(v8, "a.json"), JSON.stringify({ result: [{ url: `file://${join(root, "herdr", "src", "empty.mjs")}`, functions: [] }] }));
    const out = join(root, "coverage", "out");
    mkdirSync(out, { recursive: true });
    const r = spawnSync(
      process.execPath,
      [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root, "--strict"],
      { encoding: "utf8", cwd: ROOT },
    );
    assert.equal(r.status, 4, `a file that produced no row must refuse, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /measured but carrying no lcov row: herdr\/src\/empty\.mjs/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#696 the tokenizer reading agrees with the converter end to end on a comment-only false friend", () => {
  const r = gapHits(
    {
      "herdr/src/server.mjs": '// import "./ghost.mjs";\nimport { r } from "./real.mjs";\nexport const v = r;\n',
      "herdr/src/real.mjs": REPLY,
      "herdr/src/ghost.mjs": REPLY,
    },
    ["herdr/src/server.mjs"],
  );
  assert.equal(r.status, 4, "the real import is still a gap");
  assert.match(r.stderr, /herdr\/src\/real\.mjs \(imported by herdr\/src\/server\.mjs\)/);
  assert.doesNotMatch(r.stderr, /ghost\.mjs/, "a commented-out import never manufactures a gap");
});

test("an empty string literal is not an import and must not abort the scan", () => {
  assert.deepEqual(
    staticSpecs('const s = "";\nconst t = "";'),
    [],
    "the scanner's string handler sees every string token, so demanding a non-empty value here aborted on 740 of the repo's 1339 tracked files and took the strict coverage gate down with it",
  );
  assert.throws(
    () => staticSpecs('import "";'),
    /empty one resolves to the importing file itself/,
    "an empty specifier behind a specifier keyword is still the bug the guard is for, so it must still throw",
  );
});
