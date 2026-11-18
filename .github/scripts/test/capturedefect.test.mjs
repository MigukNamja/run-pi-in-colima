import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");

function capFixture(files, measuredRels) {
  const root = mkdtempSync(join(tmpdir(), "capturegap-"));
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, text);
  }
  const v8 = join(root, "coverage", "v8");
  mkdirSync(v8, { recursive: true });
  const result = measuredRels.map((rel) => ({
    url: `file://${join(root, ...rel.split("/"))}`,
    functions: [{ functionName: "", ranges: [{ startOffset: 0, endOffset: files[rel].length, count: 1 }], isBlockCoverage: false }],
  }));
  writeFileSync(join(v8, "a.json"), JSON.stringify({ result }));
  return { root, v8 };
}

function convert({ root, v8, extra = [] }) {
  const out = join(root, "coverage", "out");
  mkdirSync(out, { recursive: true });
  const r = spawnSync(process.execPath, [join(ROOT, "harness", "lib", "v8tolcov.mjs"), "--v8", v8, "--out", out, "--root", root, ...extra], {
    encoding: "utf8",
    cwd: ROOT,
  });
  return { r, out };
}

const SRV = 'import "../test/helper.mjs";\nimport { r } from "./replies.mjs";\nexport function boot() {\n  return r();\n}\n';
const REPLY = "export function r() {\n  return 1;\n}\n";
const FIXTURE = { "herdr/src/server.mjs": SRV, "herdr/src/replies.mjs": REPLY, "herdr/test/helper.mjs": "export const h = 1;\n" };

test("#696 a measured module whose static import has no record refuses the capture as defective, naming both files", () => {
  const fixture = capFixture(FIXTURE, ["herdr/src/server.mjs"]);
  try {
    const { r, out } = convert({ ...fixture, extra: ["--strict"] });
    assert.equal(r.status, 4, `a record with a hole in it must exit 4, got ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /capture-defective: the record cannot prove this run measured the tree — nothing recorded/);
    assert.match(
      r.stderr,
      /herdr\/src\/replies\.mjs \(imported by herdr\/src\/server\.mjs\)/,
      "the gap names the absent file and the measured file that imports it — an import always evaluates, so a module that ran cannot be uncovered",
    );
    assert.doesNotMatch(r.stderr, /herdr\/test\/helper\.mjs/, "a policy-excluded import (test/) is never a gap");
    assert.equal(existsSync(join(out, "js-lcov.info")), false, "a defective record is never written — nothing to score against");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("#696 without --strict the same capture converts, and records the file it measured", () => {
  const fixture = capFixture(FIXTURE, ["herdr/src/server.mjs"]);
  try {
    const { r, out } = convert(fixture);
    assert.equal(r.status, 0, `the report path is unchanged: ${r.stderr}`);
    const lcov = readFileSync(join(out, "js-lcov.info"), "utf8");
    assert.match(lcov, /SF:herdr\/src\/server\.mjs/);
    assert.doesNotMatch(lcov, /SF:herdr\/src\/replies\.mjs/, "the fixture never measured it — the point of the gap");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("#696 a re-export and a ../ import are load edges too — both gap under --strict", () => {
  const src = 'export * from "./star.mjs";\nexport { a } from "../shared/a.mjs";\nexport const n = 1;\n';
  const fixture = capFixture(
    { "herdr/src/index.mjs": src, "herdr/src/star.mjs": REPLY, "herdr/shared/a.mjs": "export const a = 1;\n" },
    ["herdr/src/index.mjs"],
  );
  try {
    const { r } = convert({ ...fixture, extra: ["--strict"] });
    assert.equal(r.status, 4, r.stderr);
    assert.match(r.stderr, /herdr\/src\/star\.mjs \(imported by herdr\/src\/index\.mjs\)/);
    assert.match(r.stderr, /herdr\/shared\/a\.mjs \(imported by herdr\/src\/index\.mjs\)/, "a ../ target resolves back into the tree and is still a load edge");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("#696 a target this converter cannot measure is a diagnostic, never a refusal", () => {
  const src = 'import "./types.mts";\nimport "./pkg.json";\nimport "./thing";\nexport const n = 1;\n';
  const fixture = capFixture(
    { "herdr/src/loop.mjs": src, "herdr/src/types.mts": "export type T = 1;\n", "herdr/src/pkg.json": "{}\n", "herdr/src/thing.mjs": REPLY },
    ["herdr/src/loop.mjs"],
  );
  try {
    const { r } = convert({ ...fixture, extra: ["--strict"] });
    assert.equal(r.status, 0, `an unmeasurable target must never refuse a night: ${r.stderr}`);
    assert.match(r.stderr, /static import target\(s\) this converter cannot measure/, "the diagnostic is still printed");
    assert.match(r.stderr, /herdr\/src\/types\.mts/);
    assert.doesNotMatch(r.stderr, /capture-defective/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("#696 the degenerate floor keeps its own exit (3), so a sub-floor capture is never read as a record defect", () => {
  const fixture = capFixture({ "herdr/src/one.mjs": REPLY }, ["herdr/src/one.mjs"]);
  try {
    const { r } = convert({ ...fixture, extra: ["--strict", "--min-files", "40"] });
    assert.equal(r.status, 3, `the floor is not a defect channel: ${r.stderr}`);
    assert.match(r.stderr, /degenerate capture: 1 measured file\(s\) < floor 40/);
    assert.doesNotMatch(r.stderr, /capture-defective/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
