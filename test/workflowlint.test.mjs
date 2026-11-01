import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOWS = join(ROOT, ".github", "workflows");
const ACTION_DIR = join(ROOT, ".github", "actions", "install-actionlint");
const ACTION = join(ACTION_DIR, "action.yml");
const TEST_YML = join(WORKFLOWS, "test.yml");

const readWorkflows = () =>
  readdirSync(WORKFLOWS).sort().map((name) => ({ name, text: readFileSync(join(WORKFLOWS, name), "utf8") }));

const lintsWorkflows = ({ name, text }) =>
  text.includes("./.github/actions/install-actionlint") && text.includes("$ACTIONLINT_BIN");

test("the actionlint pin lives once under .github/ — version, asset, sha256, and no workflow copy", () => {
  const action = readFileSync(ACTION, "utf8");
  const versions = action.match(/v1\.7\.7/g) ?? [];
  const assets = action.match(/actionlint_1\.7\.7_linux_amd64\.tar\.gz/g) ?? [];
  const shas = action.match(/\b[0-9a-f]{64}\b/g) ?? [];
  assert.equal(versions.length, 1, `the composite action must carry exactly one pinned version (${ACTION})`);
  assert.equal(assets.length, 1, "exactly one pinned asset filename — note amd64, unlike gitleaks' x64");
  assert.equal(shas.length, 1, "exactly one 64-hex sha256");
  assert.match(action, /ACTIONLINT_BIN/, "the action must export ACTIONLINT_BIN for the later steps");
  for (const { name, text } of readWorkflows()) {
    assert.ok(!/1\.7\.7|actionlint_.*\.tar\.gz|\b[0-9a-f]{64}\b/.test(text), `${name} must not carry its own copy of the actionlint pin — use ./.github/actions/install-actionlint`);
  }
});

test("closure: every workflow file is linted by some OTHER workflow (#143's property)", () => {
  const files = readWorkflows();
  const linters = files.filter(lintsWorkflows).map((f) => f.name);
  assert.ok(
    linters.length > 0,
    "no workflow lints the workflows — the #139 shape (a YAML typo yields a run with no jobs and no log to read) is unguarded. Add .github/workflows/workflow-lint.yml (all-branches trigger) and the same step in test.yml, both through ./.github/actions/install-actionlint",
  );
  for (const file of files) {
    const others = linters.filter((l) => l !== file.name);
    assert.ok(
      others.length > 0,
      `${file.name} is not linted by any other workflow — a typo in it would yield a run with zero jobs and no log (the #139 incident). The coverage table needs a workflow that starts even when this one cannot`,
    );
  }
});

test("discovery: every linting workflow runs the binary with NO path arguments", () => {
  const linters = readWorkflows().filter(lintsWorkflows);
  assert.ok(linters.length > 0, "no workflow lints the workflows — see the closure test's message");
  for (const { name, text } of linters) {
    const runLines = text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("run:") && l.includes("ACTIONLINT_BIN"));
    assert.ok(runLines.length > 0, `${name} installs the linter but never runs it`);
    for (const line of runLines) {
      assert.match(
        line,
        /^run:\s*(['"])("\$ACTIONLINT_BIN"|'\$ACTIONLINT_BIN')\1$/,
        `${name} must run actionlint with no path arguments — no-arg actionlint lints all of .github/workflows/ and auto-discovers new files; an explicit path list goes stale the moment someone adds a workflow`,
      );
    }
  }
});

test("triggers: every linting workflow fires on every branch push (the #139 shape was a branch push)", () => {
  const linters = readWorkflows().filter(lintsWorkflows);
  assert.ok(linters.length > 0, "no workflow lints the workflows — see the closure test's message");
  for (const { name, text } of linters) {
    assert.match(
      text,
      /push:\s*\n\s*branches:(?:\s*\n\s*-\s*["']?\*\*["']?|\s*\[["']?\*\*["']?\])/,
      `${name} must trigger on push to every branch (branches: ["**"]) — a main-only trigger cannot report a broken file on the branch push that introduced it`,
    );
  }
});

test("order: in test.yml the lint runs right after checkout, before npm ci", () => {
  const yml = readFileSync(TEST_YML, "utf8");
  const checkout = yml.indexOf("actions/checkout@");
  const install = yml.indexOf("./.github/actions/install-actionlint");
  const run = yml.indexOf('$ACTIONLINT_BIN"');
  const npmCi = yml.indexOf("run: npm ci");
  assert.ok(install > -1, "test.yml must install actionlint through the shared action");
  assert.ok(checkout > -1 && install > checkout, "the lint install must come after checkout");
  assert.ok(run > install, "the lint must actually run in test.yml");
  assert.ok(npmCi > -1 && run < npmCi, "the lint must run BEFORE npm ci — it fails fast and does not burn the suite's minute, and it is the step that reports a broken workflow-lint.yml");
});
