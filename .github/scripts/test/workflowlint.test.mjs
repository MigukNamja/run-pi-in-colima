import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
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

test("#599 the AFK image bakes the composite action's actionlint pin, and the smoke derives it (cross-pin)", () => {
  const action = readFileSync(ACTION, "utf8");
  const version = action.match(/releases\/download\/v(\d+\.\d+\.\d+)\//)?.[1];
  const x64 = action.match(/\b([0-9a-f]{64})\b/)?.[1];
  assert.ok(version && x64, "fixture: the composite action must carry the pinned version and sha256");
  const tpl = readFileSync(join(ROOT, "bin", "lib", "slice", "tpl", "Dockerfile.afk.tpl"), "utf8");
  assert.match(tpl, new RegExp(`AL_VERSION=${version};`), `Dockerfile.afk.tpl must bake the composite action's actionlint version (${version}) — one pin, not two`);
  assert.ok(tpl.includes(x64), "Dockerfile.afk.tpl's amd64 digest must equal the composite action's sha256");
  assert.match(tpl, /x86_64\) AL_ARCH=amd64; AL_SHA256=[0-9a-f]{64}/, "Dockerfile.afk.tpl must carry the amd64 asset name — amd64, unlike gitleaks' x64");
  assert.match(tpl, /aarch64\|arm64\) AL_ARCH=arm64; AL_SHA256=[0-9a-f]{64}/, "Dockerfile.afk.tpl must carry the arm64 digest (the sandbox host is arm64)");
  assert.match(tpl, /sha256sum -c -/, "the digest must be verified during the build");
  assert.match(tpl, /actionlint version mismatch/, "the build must refuse an installed actionlint that drifts from the pin");
  assert.match(tpl, /\*\) echo "unsupported architecture for the actionlint install: \$\(uname -m\)" >&2; exit 1/, "Dockerfile.afk.tpl must refuse an unknown arch loudly, never install an unpinned binary");
  assert.match(tpl, /command -v gitleaks actionlint repowise/, "the build must assert the whole tool census resolves on PATH — a build that loses a tool fails its own build");
  const smokeLib = readFileSync(join(ROOT, "bin", "lib", "image", "imagebuildlib", "smoke.sh"), "utf8");
  const pinFn = smokeLib.slice(smokeLib.indexOf("actionlint_ci_pin() {"), smokeLib.indexOf("smoke_actionlint() {"));
  assert.match(pinFn, /^actionlint_ci_pin\(\) \{\n  sed -nE/, "the pin helper must read the composite action with sed -nE");
  assert.match(pinFn, /install-actionlint\/action\.yml/, "the pin helper must read the composite action");
  assert.doesNotMatch(pinFn, /\d+\.\d+\.\d+/, "actionlint_ci_pin must not carry a second version literal — the composite action is the pin");
  const smoke = smokeLib.slice(smokeLib.indexOf("smoke_actionlint() {"), smokeLib.indexOf("image_ensure_smoke() {"));
  assert.match(smoke, /-e ACTIONLINT_EXPECT="\$al_pin"/, "the smoke must pass the composite action's pin into the container");
  assert.match(smoke, /\[\[ -n "\$al_pin" \]\]/, "the smoke must refuse to build when the composite action loses its pin (empty expectation)");
  assert.match(smoke, /case "\$\(actionlint --version 2>&1\)" in "\$ACTIONLINT_EXPECT"\*\)/, "the smoke must refuse an actionlint whose version drifts from the CI pin");
  const netless = smoke.slice(smoke.indexOf("actionlint pinned version"));
  assert.match(netless, /--network none --entrypoint sh/, "the actionlint smoke run must be network-isolated — the offline proof is the point (#512's lesson, one tool over)");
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
