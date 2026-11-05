
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const AFKSLICE = resolve(ROOT, "bin", "lib", "afkslice.sh");
const PROVIDERKEYS = resolve(ROOT, "bin", "lib", "providerkeys.sh");
const SC_CLI = resolve(ROOT, "node_modules", "@ai-hero", "sandcastle", "dist", "main.js");
const TRACKED_MAIN = resolve(ROOT, ".sandcastle", "main.mts");

const MODEL = "glm-5.3-flash";
const THINKING = "medium";
const TEMPLATE = "blank";
const TRACKER = "github-issues";
const IMAGE_AFK = "sandcastle:run-pi-in-colima-afk";

const MODELS_SRC = resolve(ROOT, "test", "fixtures", "models.json");

test("#348: the guard's models source is hermetic — the installable fixture, never the tree's rendered artifact", () => {
  assert.equal(MODELS_SRC, resolve(ROOT, "test", "fixtures", "models.json"),
    "MODELS_SRC must be the placeholder-keyed fixture unconditionally: on any provisioned tree the gitignored .sandcastle/models.json exists first, its keyless-sentinel apiKeys make pk_parse correctly derive no provider keys, the regeneration then emits no provider deletes, and the #270 guard convicts the tracked bytes of a hand edit that does not exist (#348 — CI cannot see this; the file is untracked)");
});

function firstDiffLine(tracked, regenerated) {
  const a = tracked.toString("utf8").split("\n");
  const b = regenerated.toString("utf8").split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      return `first difference at line ${i + 1}:\n  tracked:     ${JSON.stringify(a[i] ?? "<absent>")}\n  regenerated: ${JSON.stringify(b[i] ?? "<absent>")}`;
    }
  }
  return "no line-level difference (length or encoding only)";
}

let cachedRegeneration = null;

function regenerateMain() {
  if (cachedRegeneration) return cachedRegeneration;

  assert.ok(existsSync(TRACKED_MAIN),
    ".sandcastle/main.mts is missing from the checkout — it is a tracked scaffold artifact; restore it (git checkout -- .sandcastle/main.mts)");
  assert.ok(existsSync(SC_CLI),
    "@ai-hero/sandcastle is not installed — run npm install (or npm ci) first; the guard drives the real stock CLI (#270)");
  assert.ok(existsSync(MODELS_SRC),
    "no models source — test/fixtures/models.json is missing; the guard derives MODEL_REF/PK_REQUIRED_LIST from the installable fixture, never the tree's rendered artifact (#348)");

  const dir = mkdtempSync(join(tmpdir(), "regenparity-"));
  try {
    const repo = join(dir, "repo");
    const initDir = join(dir, "init");
    const stub = join(dir, "stub");
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    mkdirSync(initDir, { recursive: true });
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "regenparity-fixture", version: "0.0.0", private: true }, null, 2) + "\n");
    const gi = spawnSync("git", ["init", "-q"], { cwd: repo });
    assert.equal(gi.status, 0,
      "the fixture repo must be a git repo — init-repo.sh refuses a non-git directory (line 204) and the #279 comment-strip post-pass inside phase_afk_slice rides repoRoot(), so a non-git fixture no longer models the real path");
    for (const name of ["docker", "gh"]) writeFileSync(join(stub, name), "#!/bin/sh\nexit 1\n");
    writeFileSync(join(stub, "pi"), "#!/bin/sh\necho 9.9.9\n");
    for (const name of ["docker", "gh", "pi"]) chmodSync(join(stub, name), 0o755);
    const env = { ...process.env, PATH: `${stub}:${process.env.PATH}` };

    const init = spawnSync(process.execPath, [
      SC_CLI, "init",
      "--agent", "pi", "--sandbox", "docker",
      "--template", TEMPLATE, "--issue-tracker", TRACKER, "--model", MODEL,
      "--create-label", "true", "--build-image", "false", "--install-template-deps", "false",
    ], { cwd: initDir, encoding: "utf8", env });
    assert.equal(init.status, 0, `pinned stock init failed (offline flags): ${init.stderr || init.stdout}`);
    const initSc = join(initDir, ".sandcastle");
    for (const f of ["Dockerfile", "main.mts", "prompt.md"]) {
      assert.ok(existsSync(join(initSc, f)), `stock init output incomplete (missing ${f}) — the installer refuses this same shape`);
    }

    const pk = spawnSync("bash", ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(PROVIDERKEYS)}`,
      `pk_parse ${JSON.stringify(MODELS_SRC)} || exit 3`,
      '[[ -z "$PK_REFUSAL_TEXT" ]] || { printf \'%s\\n\' "$PK_REFUSAL_TEXT" >&2; exit 4; }',
      `pk_model_ref ${JSON.stringify(MODELS_SRC)} ${JSON.stringify(MODEL)} || { printf '%s\\n' "$PK_MODEL_ERR" >&2; exit 5; }`,
      'printf \'MODEL_REF=%s\\n\' "$PK_MODEL_REF"',
      'printf \'KEYS=%s\\n\' "$PK_REQUIRED_LIST"',
    ].join("\n")], { encoding: "utf8" });
    assert.equal(pk.status, 0, `parse-owner derivation failed (pk_parse/pk_model_ref): ${pk.stderr}`);
    const modelRef = /^MODEL_REF=(.*)$/m.exec(pk.stdout)?.[1];
    const keys = /^KEYS=(.*)$/m.exec(pk.stdout)?.[1];
    assert.ok(modelRef && keys !== undefined, `parse-owner output unreadable: ${pk.stdout}`);

    const phase = spawnSync("bash", ["-c", [
      "set -euo pipefail",
      `cd ${JSON.stringify(repo)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      "info() { :; }",
      "warn() { :; }",
      "ensure_dockerignore() { :; }",
      'dockerignore_entries() { printf "%s\\n" "node_modules" ".git" ".sandcastle/.env"; }',
      `SCRIPT_DIR=${JSON.stringify(resolve(ROOT, "bin"))}`,
      `MODEL=${JSON.stringify(MODEL)}`,
      `MODEL_REF=${JSON.stringify(modelRef)}`,
      `THINKING=${JSON.stringify(THINKING)}`,
      `IMAGE_AFK=${JSON.stringify(IMAGE_AFK)}`,
      `PK_REQUIRED_LIST=${JSON.stringify(keys)}`,
      `TRACKER=${JSON.stringify(TRACKER)}`,
      "SKIP_BUILD=1",
      `source ${JSON.stringify(AFKSLICE)}`,
      `phase_afk_slice ${JSON.stringify(initSc)} ${JSON.stringify(initDir)}`,
    ].join("\n")], { encoding: "utf8", env });
    assert.equal(phase.status, 0, `phase_afk_slice failed over the real init output: ${phase.stderr}`);

    const regenerated = readFileSync(join(repo, ".sandcastle", "main.mts"));
    assert.ok(regenerated.length > 0, "the regenerated main.mts is empty — the phase produced nothing");
    cachedRegeneration = regenerated;
    return cachedRegeneration;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#270: the guard — the tracked .sandcastle/main.mts is byte-identical to its regeneration (#260/#269)", () => {
  const tracked = readFileSync(TRACKED_MAIN);
  const regenerated = regenerateMain();
  assert.ok(regenerated.equals(tracked), [
    "the tracked .sandcastle/main.mts diverged from its regeneration output —",
    "it carries a hand edit the stock-init + parameterize + #260-wiring path never emits (a2dd00c's class).",
    firstDiffLine(tracked, regenerated),
    "Make the change in the passes (bin/lib/afkslice.sh's wiring program or bin/lib/parameterize.awk),",
    "or re-run bin/init-repo.sh and commit ITS output — hand edits do not survive regeneration.",
  ].join("\n"));
});

test("#270: the comparison bites — a #260-class one-line insert into the tracked bytes fails it", () => {
  const trackedLines = readFileSync(TRACKED_MAIN, "utf8").split("\n");
  assert.match(trackedLines[0], /^import /,
    "the tracked main.mts lost its import block — the perturbation below no longer models the a2dd00c shape");
  const perturbed = Buffer.from([
    trackedLines[0],
    "// hand-inserted drift the regeneration path never emits (the a2dd00c shape)",
    ...trackedLines.slice(1),
  ].join("\n"), "utf8");
  assert.ok(!perturbed.equals(regenerateMain()),
    "a one-line hand insert byte-equalled the regeneration output — the guard's comparison cannot detect #260-class drift");
});
