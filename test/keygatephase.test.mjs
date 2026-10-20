// Seam: the installer's key-gate phase (slice ⑤ of the installer split,
// #131 — the last slice; the shape proofs were ①–④). The §6 gate block —
// host parse + verdict die/print, the canonical env template, .env
// create-once + chmod, .env.example rewrite, .gitignore lines, the
// validation matrix, the model-reference resolution, the removed-provider
// guard and the stale-key warn — moves from bin/init-repo.sh into
// bin/lib/keygate.sh (installer-private), behind ONE entry function:
//
//   phase_key_gate
//
// Explicit args in: none — config globals in (REPO, MODEL, MODEL_EXPLICIT),
// documented in the module header. Globals OUT (the rest of the installer
// reads them after the phase returns): ENV_DIR, ENV_FILE, ENV_EXAMPLE,
// MODELS_SRC, MODEL_REF, and pk_parse's PK_REQUIRED_LIST. The gate runs
// before any build; models.json is validated before the Dockerfile render —
// the orchestrator's sequence enforces both; the phase assumes them
// (documented in the module header).
//
// Offline proof: the gate is pure file/string work (pk_parse is a node
// one-shot; the matrix is grep/classify) — fake HOME carries the host
// models.json; no docker, no npm registry.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "keygate.sh");

const HOST = {
  providers: {
    greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
  },
};

function fixtureRepo({ host = HOST, env = null, example = null, tuiRef = null, baseline = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "keygate-"));
  const home = join(dir, "pihome");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify(host, null, 2) + "\n");
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  if (env !== null) writeFileSync(join(dir, ".sandcastle", ".env"), env);
  if (example !== null) writeFileSync(join(dir, ".sandcastle", ".env.example"), example);
  if (tuiRef !== null) writeFileSync(join(dir, ".sandcastle", "tui.mts"), `const MODEL_REF = "${tuiRef}";\n`);
  if (baseline !== null) writeFileSync(join(dir, ".sandcastle", "models.json"), JSON.stringify(baseline, null, 2) + "\n");
  return dir;
}

const VALID_ENV = "GREENPT_API_KEY=real-key-material-1\nGH_TOKEN=real-token-1\n";

function runPhase(repo, { model = "greenpt/glm-5.3-flash", explicit = "1" } = {}) {
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repo)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { printf \'INFO: %s\\n\' "$*"; }',
    'warn() { printf \'WARN: %s\\n\' "$*"; }',
    'have() { command -v "$1" >/dev/null 2>&1; }',
    `HOME=${JSON.stringify(join(repo, "pihome"))}`,
    `REPO=${JSON.stringify(repo)}`,
    `MODEL=${JSON.stringify(model)}`,
    `MODEL_EXPLICIT=${explicit}`,
    "THINKING=off",
    `source ${JSON.stringify(MODULE)}`,
    "phase_key_gate",
    // Globals OUT: the rest of the installer reads these after the phase
    // returns (the scaffold, the AFK slice, the launchers render).
    'printf "REF=%s\\n" "$MODEL_REF"',
    'printf "ENVF=%s\\n" "$ENV_FILE"',
    'printf "REQ=%s\\n" "$PK_REQUIRED_LIST"',
    'printf "MSRC=%s\\n" "$MODELS_SRC"',
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  return { r };
}

test("#131: phase_key_gate exists in the module — red until the phase lands", () => {
  assert.ok(existsSync(MODULE), "bin/lib/keygate.sh must exist (installer-private phase module)");
});

test("#131: a fresh repo gets the canonical .env (0600) and then refuses — nothing else is provisioned", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "empty key values must refuse (nothing is provisioned until keys are pasted)");
    assert.match(r.stderr, /provider key\(s\) missing or placeholder/, "the refusal must be the validation matrix's one-message form");
    const envp = join(repo, ".sandcastle", ".env");
    assert.ok(existsSync(envp), "the template .env must exist (created once, then validated)");
    assert.equal(statSync(envp).mode & 0o777, 0o600, ".env must be 0600 every run");
    const body = readFileSync(envp, "utf8");
    assert.match(body, /^GREENPT_API_KEY=$/m, "the template carries one var line per copied provider's declared reference");
    assert.match(body, /^GH_TOKEN=$/m, "GH_TOKEN stays demanded separately (the one name exempt from derivation)");
    assert.match(body, /issue-tracker env vars/, "the canonical template ends with the user-owned block marker");
    for (const f of ["Dockerfile", "Dockerfile.afk", "tui.mts"]) {
      assert.ok(!existsSync(join(repo, ".sandcastle", f)), `nothing else may be provisioned on refusal (${f})`);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131: the happy path — write-once .env untouched, .env.example user block preserved, .gitignore lines, key check OK", () => {
  const repo = fixtureRepo({
    env: VALID_ENV,
    example: [
      "# Copied provider key (declared by your models.json as ${GREENPT_API_KEY}) — REQUIRED:",
      "# paste the real key (0600, gitignored; the installer never writes this file).",
      "GREENPT_API_KEY=",
      "# GitHub API token for the in-container gh CLI — required: every provisioning",
      "# ships the AFK slice (github-issues tracker + bin/afk.sh).",
      "# Use a FINE-GRAINED PAT, not a classic one and not gh CLI's gho_ login token:",
      "#   https://github.com/settings/personal-access-tokens/new",
      "#   Repository access: only this repository",
      "#   Permissions: Issues = Read and write, Contents = Read (Metadata is implied)",
      "# Deploy keys are git-over-SSH only and cannot call the API, so this token is",
      "# the one credential that is NOT the deploy key — keep it as narrow as the key.",
      "GH_TOKEN=",
      "# --- issue-tracker env vars: the block below is USER-OWNED — the installer preserves it across re-runs (#37) ---",
      "JIRA_TOKEN=my-own-value",
    ].join("\n") + "\n",
  });
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.match(r.stdout, /key check OK/, "the matrix must confirm before the phase returns");
    assert.match(r.stdout, /already exists — leaving it untouched \(write-once\)/, "a pre-existing .env must never be overwritten");
    assert.equal(readFileSync(join(repo, ".sandcastle", ".env"), "utf8"), VALID_ENV, "write-once: byte-identical after the run");
    const example = readFileSync(join(repo, ".sandcastle", ".env.example"), "utf8");
    assert.match(example, /JIRA_TOKEN=my-own-value/, "the user-owned issue-tracker block must survive the rewrite (#37)");
    assert.match(example, /^GREENPT_API_KEY=$/m, "the canonical header still propagates");
    const gitignore = readFileSync(join(repo, ".sandcastle", ".gitignore"), "utf8");
    for (const line of [".env", "pi-sessions/", ".image-build-hash", ".image-build-hash-afk"]) {
      assert.match(gitignore, new RegExp(`^${line.replace(/[/.]/g, "\\$&")}$`, "m"), `.gitignore must carry ${line}`);
    }
    assert.equal(statSync(join(repo, ".sandcastle", ".env")).mode & 0o777, 0o600, ".env must be 0600 every run");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131: globals survive the phase's return (MODEL_REF, ENV_FILE, PK_REQUIRED_LIST, MODELS_SRC)", () => {
  const repo = fixtureRepo({ env: VALID_ENV });
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.match(r.stdout, /^REF=greenpt\/glm-5\.3-flash$/m, "MODEL_REF must carry the resolved qualified reference");
    assert.match(r.stdout, /^ENVF=.*\/\.sandcastle\/\.env$/m, "ENV_FILE must carry its installer value ($REPO/.sandcastle/.env)");
    assert.match(r.stdout, /^REQ=GREENPT_API_KEY$/m, "PK_REQUIRED_LIST must carry the derived names (pk_parse's bucket)");
    assert.match(r.stdout, /^MSRC=/m, "MODELS_SRC must survive (the models-file phase consumes it later)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131: violations refuse with the parse verdict's rendered text", () => {
  const dirty = JSON.parse(JSON.stringify(HOST));
  dirty.providers.greenpt.apiKey = "sk-0123456789abcdef";
  const repo = fixtureRepo({ host: dirty, env: VALID_ENV });
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "a dirty host set must refuse");
    assert.match(r.stderr, /models\.json credential violations — refusing to continue/, "the refusal must carry the policy header");
    assert.match(r.stderr, /greenpt/, "the rendered per-provider block must name the provider");
    assert.ok(!r.stderr.includes("sk-0123456789abcdef"), "values are never echoed");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131: the removed-provider guard — a silent rebind refuses; an explicit --model is a deliberate re-choice", () => {
  const repo = fixtureRepo({ env: VALID_ENV, tuiRef: "oldprov/m-9" });
  try {
    let { r } = runPhase(repo, { model: "glm-5.3-flash", explicit: "0" });
    assert.notEqual(r.status, 0, "a default that resolves through a removed provider must stop BEFORE provisioning");
    assert.match(r.stderr, /resolves through provider 'oldprov', which the copied set no longer has/, "the refusal names the removed provider");
    assert.match(r.stderr, /pass --model <provider\/id> to choose explicitly/, "the remedy is spelled out");
    ({ r } = runPhase(repo, { model: "greenpt/glm-5.3-flash", explicit: "1" }));
    assert.equal(r.status, 0, `an explicit --model is a deliberate re-choice: ${r.stderr}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131: the stale-key warn — reported and LEFT (.env is never written to)", () => {
  const baseline = {
    providers: {
      greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
      oldp: { baseUrl: "https://old.invalid", apiKey: "${OLDP_API_KEY}", models: [{ id: "old-1" }] },
    },
  };
  const repo = fixtureRepo({ env: VALID_ENV + "OLDP_API_KEY=stale-but-present\n", baseline });
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `the stale report must not refuse: ${r.stderr}`);
    assert.match(r.stdout, /OLDP_API_KEY is still in .* but no copied provider declares it .*left as-is/, "the stale key is warned");
    assert.match(readFileSync(join(repo, ".sandcastle", ".env"), "utf8"), /^OLDP_API_KEY=/m, "the stale key stays (write-once)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131: missing keys refuse via the module-owned gate calls, one message for all provider keys", () => {
  const repo = fixtureRepo({
    env: "GREENPT_API_KEY=\nGH_TOKEN=real-token-1\n",
  });
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "empty values must refuse");
    assert.match(r.stderr, /GREENPT_API_KEY is missing/, "each missing key gets one line");
    assert.ok(!r.stderr.includes("GH_TOKEN is missing"), "GH_TOKEN's refusal is separate — the provider matrix reports only provider keys");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131: GH_TOKEN keeps its separate byte-identical refusal", () => {
  const repo = fixtureRepo({
    env: "GREENPT_API_KEY=real-key-material-1\n",
  });
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "a missing GH_TOKEN must refuse (every provisioning ships the AFK slice)");
    assert.match(r.stderr, /GH_TOKEN/, "GH_TOKEN's separate refusal names the one exempt key");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
