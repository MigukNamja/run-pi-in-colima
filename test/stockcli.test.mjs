import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { REPO_ROOT, STOCK_CLI, STOCK_CLI_SKIP, loadsStockCli, omitStockCli, stockCliFilter, stockCliPath, stockCliSkipReason, stockCliSuites } from "../harness/lib/stockcli.mjs";

const CLI = "module.exports = {};\n";
const EAGER = 'import { renderedEntryPath } from "../harness/lib/renderedentry.mjs";\nexport const MAIN = renderedEntryPath("main.mts");\n';
const LAZY = 'import { renderedEntryPath } from "../harness/lib/renderedentry.mjs";\nexport function main() { return renderedEntryPath("main.mts"); }\n';

function tree(files) {
  const dir = mkdtempSync(join(tmpdir(), "stockcli-"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return dir;
}

test("stockCliPath resolves the pinned entry under any root, and the module's own root is the repo", () => {
  assert.equal(stockCliPath("/tmp/wherever"), join("/tmp/wherever", "node_modules", "@ai-hero", "sandcastle", "dist", "main.js"));
  assert.equal(STOCK_CLI, stockCliPath());
  assert.ok(STOCK_CLI.startsWith(join(REPO_ROOT, "node_modules")), `STOCK_CLI resolved to ${STOCK_CLI} outside the repo root ${REPO_ROOT}; the omission would then probe a tree the runner never runs`);
  assert.throws(() => stockCliPath(""), /join\(\) with an empty root/, "an empty root silently resolved the CLI under the working directory instead of refusing");
});

test("stockCliSkipReason is false only when that root has the CLI installed, and names the path when it does not", () => {
  const bare = tree({ "keep.txt": "x\n" });
  const withCli = tree({ "node_modules/@ai-hero/sandcastle/dist/main.js": CLI });
  try {
    const why = stockCliSkipReason(bare);
    assert.notEqual(why, false, "a root with no install reported no reason, so the runner would run suites it cannot load");
    assert.ok(why.includes(join(bare, "node_modules", "@ai-hero", "sandcastle", "dist", "main.js")), `the reason ${JSON.stringify(why)} does not name the path that is missing`);
    assert.equal(stockCliSkipReason(withCli), false, "a root holding the CLI still reported a skip");
    assert.ok(stockCliSkipReason(REPO_ROOT) === false || typeof stockCliSkipReason(REPO_ROOT) === "string");
    assert.notEqual(STOCK_CLI_SKIP, undefined);
  } finally {
    rmSync(bare, { recursive: true, force: true });
    rmSync(withCli, { recursive: true, force: true });
  }
});

test("loadsStockCli follows the import graph and fires only on a module-scope render", () => {
  const eager = tree({ "a.test.mjs": EAGER });
  const lazy = tree({ "a.test.mjs": LAZY });
  const throughKit = tree({
    "a.test.mjs": 'import { M } from "./kit.mjs";\nexport const x = 1;\n',
    "kit.mjs": EAGER,
  });
  const clean = tree({ "a.test.mjs": LAZY, "kit.mjs": LAZY });
  try {
    assert.equal(loadsStockCli(join(eager, "a.test.mjs")), true, "a module-scope render was not detected");
    assert.equal(loadsStockCli(join(lazy, "a.test.mjs")), false, "a render inside a function body is not an import-time failure and was omitted anyway");
    assert.equal(loadsStockCli(join(throughKit, "a.test.mjs")), true, "the render one module away through a kit was not followed");
    assert.equal(loadsStockCli(join(clean, "a.test.mjs")), false, "a tree with no render reported a render");
    assert.throws(() => loadsStockCli(""), /starts the search in the working directory/);
  } finally {
    for (const dir of [eager, lazy, throughKit, clean]) rmSync(dir, { recursive: true, force: true });
  }
});

test("omitStockCli drops the eager files and names nothing it kept, and is inert when there is no skip", () => {
  const dir = tree({ "eager.test.mjs": EAGER, "lazy.test.mjs": LAZY, "plain.test.mjs": "export const x = 1;\n" });
  try {
    const names = ["eager.test.mjs", "lazy.test.mjs", "plain.test.mjs"];
    const withSkip = omitStockCli(names, dir, "not installed");
    assert.deepEqual(withSkip.omitted, ["eager.test.mjs"], `the eager file was not omitted; omitted=${JSON.stringify(withSkip.omitted)}`);
    assert.deepEqual(withSkip.kept, ["lazy.test.mjs", "plain.test.mjs"], `a file that renders inside a function body was omitted, losing coverage for no reason`);
    assert.deepEqual(omitStockCli(names, dir, false).kept, names, "an inert decision still dropped a file");
    assert.deepEqual(omitStockCli([], dir, "not installed"), { kept: [], omitted: [] });
    assert.throws(() => omitStockCli(names, dir, null), /not a reason a reader can act on/);
    assert.throws(() => omitStockCli("eager.test.mjs", dir), /has no split/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stockCliFilter is inert while the CLI is installed and refuses a base it cannot resolve", () => {
  const dir = tree({ "eager.test.mjs": EAGER, "lazy.test.mjs": LAZY, "plain.test.mjs": "export const x = 1;\n" });
  try {
    const names = ["eager.test.mjs", "lazy.test.mjs", "plain.test.mjs"];
    const kept = stockCliFilter(names, dir);
    assert.deepEqual(kept, STOCK_CLI_SKIP === false ? names : names.filter((f) => f !== "eager.test.mjs"), `stockCliFilter returned ${JSON.stringify(kept)} against a skip of ${JSON.stringify(STOCK_CLI_SKIP)}; the two decisions must agree`);
    assert.deepEqual(omitStockCli(names, dir).kept, kept, "stockCliFilter and omitStockCli disagree about what the run keeps");
    assert.throws(() => stockCliFilter(names, ""), /empty base/, "an empty base resolved the names against the working directory");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stockCliSuites reads the tree the runner walks, and keeps node_modules and non-suites out", () => {
  const dir = tree({
    "eager.test.mjs": EAGER,
    "lazy.test.mjs": LAZY,
    "plain.test.mjs": "export const x = 1;\n",
    "sub/deep.test.mjs": LAZY,
    "notes.md": "# not a suite\n",
    "node_modules/pkg.test.mjs": LAZY,
  });
  try {
    const all = ["eager.test.mjs", "lazy.test.mjs", "plain.test.mjs", "sub/deep.test.mjs"];
    const want = all.filter((f) => f !== "eager.test.mjs" || STOCK_CLI_SKIP === false);
    assert.deepEqual(stockCliSuites(dir), want, `the runner's collection returned the wrong suite set for ${JSON.stringify(STOCK_CLI_SKIP)}`);
    assert.deepEqual(
      stockCliSuites(dir, false).filter((f) => f === "sub/deep.test.mjs"),
      [],
      "a shallow glob still walked into subdirectories, so a nested suite ran twice",
    );
    assert.throws(() => stockCliSuites(""), /empty base/, "an empty base scanned the process cwd instead of refusing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});