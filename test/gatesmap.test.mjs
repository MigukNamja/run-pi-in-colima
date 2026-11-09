/**
 * Seam: docs/architecture/gates.md — the enforcement model's inventory, pinned
 * to the live wiring in both directions. A hook, workflow, verify-local step or
 * npm gate script that joins the repo without a row here fails this suite, and
 * so does a row whose wiring, implementation path or owning suite no longer
 * exists. The derivations read the wiring files themselves (verify-local's
 * --list, the .githooks and .github/workflows directories, package.json), so
 * the doc cannot ratify its own drift.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DOC = join(ROOT, "docs", "architecture", "gates.md");
const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const HOOKS = join(ROOT, ".githooks");
const PKG = join(ROOT, "package.json");

const doc = () => readFileSync(DOC, "utf8");
const pkg = () => JSON.parse(readFileSync(PKG, "utf8"));

function trackedCounts(paths) {
  const unique = [...new Set(paths)];
  const r = spawnSync("git", ["ls-files", "--", ...unique], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files ${unique.join(" ")}: ${r.stderr}`);
  const lines = r.stdout.split("\n").filter(Boolean);
  const map = new Map(unique.map((p) => [p, 0]));
  for (const line of lines) {
    for (const p of unique) {
      if (line === p || line.startsWith(`${p}/`)) map.set(p, map.get(p) + 1);
    }
  }
  return map;
}

function steps() {
  const r = spawnSync("bash", [VERIFY, "--list"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `verify-local.sh --list failed: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean);
}

const backticked = (text, pattern) => [...text.matchAll(new RegExp("`(" + pattern + ")`", "g"))].map((m) => m[1]);

function gateRows() {
  const text = doc();
  const start = text.indexOf("## The gates");
  const end = text.indexOf("## The evals");
  assert.ok(start > 0 && end > start, "docs/architecture/gates.md must carry a '## The gates' section before '## The evals'");
  return text
    .slice(start, end)
    .split("\n")
    .filter((line) => line.startsWith("| `") && line.includes("|"))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()))
    .filter((cells) => cells.length >= 6);
}

test("every verify-local step has exactly one gate row, and every row naming verify-local is a real step", () => {
  const live = steps();
  const rows = gateRows();
  assert.ok(rows.length >= live.length, `the gates table carries ${rows.length} rows for ${live.length} verify-local steps`);
  const named = rows.filter((cells) => cells.some((cell) => cell.includes("verify-local.sh")));
  const rowSteps = named.map((cells) => cells[0].replaceAll("`", ""));
  for (const step of live) {
    assert.equal(
      rowSteps.filter((s) => s === step).length,
      1,
      `verify-local.sh's "${step}" step has no single row in docs/architecture/gates.md — a step that joins the mirror undocumented is a gate no reader can find`,
    );
  }
  for (const step of rowSteps) {
    assert.ok(
      live.includes(step),
      `docs/architecture/gates.md names verify-local step "${step}", which .github/scripts/verify-local.sh does not run (its steps: ${live.join(", ")})`,
    );
  }
  assert.equal(new Set(rowSteps).size, rowSteps.length, "each verify-local step owns one row (a duplicated step row drifts)");
});

function assertHooksAndWorkflowsNamed(text) {
  for (const hook of readdirSync(HOOKS)) {
    assert.ok(text.includes(`.githooks/${hook}`), `.githooks/${hook} is not named in docs/architecture/gates.md`);
  }
  for (const workflow of readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml"))) {
    assert.ok(text.includes(workflow), `.github/workflows/${workflow} is not named in docs/architecture/gates.md`);
  }
}

function assertBacktickedWiringTracked(text) {
  const workflowTokens = [...new Set(backticked(text, "[a-z0-9-]+\\.yml"))];
  const hookTokens = [...new Set(backticked(text, "\\.githooks/[A-Za-z0-9._-]+"))];
  const tracked = trackedCounts([...workflowTokens.map((t) => `.github/workflows/${t}`), ...hookTokens]);
  for (const token of workflowTokens) {
    assert.equal(
      tracked.get(`.github/workflows/${token}`),
      1,
      `docs/architecture/gates.md names ${token}, which is not a tracked workflow file`,
    );
  }
  for (const token of hookTokens) {
    assert.equal(tracked.get(token), 1, `docs/architecture/gates.md names ${token}, which is not tracked`);
  }
}

function assertGateScriptsNamed(text) {
  const scripts = pkg().scripts;
  const gateScripts = Object.entries(scripts)
    .filter(([, cmd]) => /verify-local\.sh|graphscan\.py|complexity\.test\.mjs|repowise/.test(cmd))
    .map(([name]) => name);
  assert.ok(gateScripts.length >= 4, `expected the gate scripts in package.json, found: ${gateScripts.join(", ")}`);
  for (const name of gateScripts) {
    assert.ok(
      text.includes(`npm run ${name}`),
      `package.json's "${name}" script runs a gate but docs/architecture/gates.md never names it — a reader cannot reach the command`,
    );
  }
  for (const token of new Set(backticked(text, "npm run [A-Za-z0-9:_-]+"))) {
    const name = token.slice("npm run ".length);
    assert.ok(name in scripts, `docs/architecture/gates.md names "${token}", which package.json does not define`);
  }
}

test("every hook, workflow and npm gate script is named, and every name resolves", () => {
  const text = doc();
  assertHooksAndWorkflowsNamed(text);
  assertBacktickedWiringTracked(text);
  assertGateScriptsNamed(text);
});

function docPathTokens(text) {
  const prefixes = ["bin/", "test/", "docs/", ".github/", ".githooks/", ".pi/", "comment-gate/"];
  const exact = ["package.json", "AGENTS.md", ".gitleaks.toml"];
  const tokens = [...new Set(backticked(text, "[\\.A-Za-z0-9_/-]+"))];
  return tokens
    .filter((token) => prefixes.some((p) => token.startsWith(p)) || exact.includes(token))
    .map((token) => (token.endsWith("/") ? token.slice(0, -1) : token));
}

function gateRowSuitePaths() {
  const rowPaths = [];
  for (const cells of gateRows()) {
    const suite = cells[cells.length - 1];
    const paths = backticked(suite, "(?:[A-Za-z0-9_-]+/)?test/[A-Za-z0-9_./-]+\\.test\\.mjs");
    if (suite.includes("no in-repo suite")) {
      assert.equal(paths.length, 0, `a row claiming "no in-repo suite" names one anyway: ${suite}`);
      continue;
    }
    assert.ok(paths.length >= 1, `a gate row must name its owning suite (or say "no in-repo suite"), got: ${suite}`);
    rowPaths.push(paths);
  }
  return rowPaths;
}

function assertPathsTracked(tokens, extra) {
  const tracked = trackedCounts([...tokens, ...extra]);
  for (const token of tokens) {
    assert.ok(tracked.get(token) > 0, `docs/architecture/gates.md names ${token}, which is not tracked`);
  }
  return tracked;
}

function assertOwningSuitesSwept(rowPaths, tracked, sweeps) {
  for (const paths of rowPaths) {
    for (const path of paths) {
      assert.equal(tracked.get(path), 1, `owning suite ${path} is not tracked`);
      assert.ok(sweeps(path), `${path} is matched by no npm-test glob, so it never runs`);
    }
  }
}

test("every repo path the doc names is tracked, and every gate row names a swept owning suite", () => {
  const text = doc();
  const pathTokens = docPathTokens(text);
  const rowPaths = gateRowSuitePaths();
  const tracked = assertPathsTracked(pathTokens, rowPaths.flat());
  const pkgScripts = pkg().scripts.test;
  const globs = [...pkgScripts.matchAll(/"([^"]+\.test\.mjs)"/g)].map((m) => m[1]);
  const sweeps = (file) =>
    globs.some((g) => {
      const m = g.match(/^(.*)\/\*\.test\.mjs$/);
      return m ? new RegExp(`^${m[1]}/[^/]+\\.test\\.mjs$`).test(file) : false;
    });
  assertOwningSuitesSwept(rowPaths, tracked, sweeps);
});

test("every ADR the doc cites exists, and the doc's own ruling is one of them", () => {
  const cited = new Set([...doc().matchAll(/docs\/adr\/[0-9]{4}-[a-z0-9-]+\.md/g)].map((m) => m[0]));
  assert.ok(cited.size >= 3, `expected the gate rulings cited by path, found: ${[...cited].join(", ")}`);
  const tracked = trackedCounts([...cited]);
  for (const path of cited) {
    assert.equal(tracked.get(path), 1, `docs/architecture/gates.md cites ${path}, which is not tracked`);
  }
  assert.ok(
    [...cited].some((p) => p.includes("0034")),
    "the doc must cite the ADR that rules it — the inventory is a decision, not only a table",
  );
});
