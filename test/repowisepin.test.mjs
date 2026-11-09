import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const WORKFLOW = join(ROOT, ".github", "workflows", "quality-gate.yml");
const TPL = join(ROOT, "bin", "lib", "tpl", "Dockerfile.afk.tpl");
const IMAGEBUILD = join(ROOT, "bin", "lib", "imagebuild.sh");

function readWorkflowPin() {
  const yml = readFileSync(WORKFLOW, "utf8");
  const m = yml.match(/^  REPOWISE_VERSION: "([^"]+)"$/m);
  assert.ok(m, "quality-gate.yml must carry a REPOWISE_VERSION env pin (the canonical repowise version, ADR-0032)");
  return m[1];
}

function runPinFn(cwd) {
  return spawnSync("bash", ["-euo", "pipefail", "-c", 'source "$LIB" && repowise_ci_pin'], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, LIB: IMAGEBUILD },
  });
}

test("the AFK image installs the repowise version the quality-gate workflow pins (one pin)", () => {
  const pin = readWorkflowPin();
  const tpl = readFileSync(TPL, "utf8");
  assert.ok(
    /pip install [^\n]*"repowise==\$\{RW_VERSION\}"/.test(tpl),
    "Dockerfile.afk.tpl must install repowise through the venv pip from the pinned variable",
  );
  const rwVersion = tpl.match(/^    RW_VERSION=(\S+); \\$/m);
  assert.ok(rwVersion, "Dockerfile.afk.tpl must set the pinned repowise version once (RW_VERSION)");
  assert.equal(
    rwVersion[1],
    pin,
    `the AFK image's repowise pin (${rwVersion[1]}) must equal the workflow's REPOWISE_VERSION (${pin}) — a drift means the image's health gate judges a different analyzer than CI`,
  );
  assert.ok(
    /case "\$RW_ACTUAL" in \*"version \$\{RW_VERSION\}"\*\)/.test(tpl),
    "Dockerfile.afk.tpl must refuse the build when the installed repowise version drifts from RW_VERSION",
  );
});

test("the smoke battery verifies the pin offline and derives it from the workflow, not a second literal", () => {
  const lib = readFileSync(IMAGEBUILD, "utf8");
  const pinFn = lib.slice(lib.indexOf("repowise_ci_pin() {"), lib.indexOf("image_smoke_afk() {"));
  assert.match(pinFn, /^repowise_ci_pin\(\) \{\n  sed -nE/, "the pin helper must read the workflow with sed -nE");
  assert.match(pinFn, /quality-gate\.yml/, "the pin helper must read the quality-gate workflow");
  assert.doesNotMatch(pinFn, /\d+\.\d+\.\d+/, "repowise_ci_pin must not carry a second version literal — the workflow is the pin");
  const smoke = lib.slice(lib.indexOf("image_smoke_afk() {"), lib.indexOf("image_ensure() {"));
  assert.match(smoke, /--network none --entrypoint sh/, "the repowise smoke run must be network-isolated — the offline proof is the point (#512)");
  assert.match(smoke, /-e REPOWISE_EXPECT="\$rw_pin"/, "the smoke must pass the workflow-derived pin into the container");
  assert.match(smoke, /\[\[ -n "\$rw_pin" \]\]/, "the smoke must refuse to build when the workflow loses its pin (empty expectation)");
  assert.match(smoke, /case "\$\(repowise --version 2>&1\)" in \*"version \$REPOWISE_EXPECT"\*\)/, "the smoke must refuse a repowise whose version drifts from the CI pin");
  assert.match(smoke, /repowise init/, "the smoke must prove repowise init works offline (the report ingest's prerequisite)");
  assert.match(smoke, /test -f \.repowise\/config\.yaml/, "the smoke must check the init marker the report keys on");
});

test("repowise_ci_pin returns the workflow pin from any cwd", () => {
  const dir = mkdtempSync(join(tmpdir(), "rwpin-"));
  try {
    mkdirSync(join(dir, "sub"));
    const r = runPinFn(join(dir, "sub"));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), readWorkflowPin(), "repowise_ci_pin must resolve the workflow relative to the script, not the caller's cwd");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
