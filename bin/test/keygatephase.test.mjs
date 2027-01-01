
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { copyProxyFamily } from "../../harness/lib/proxymodules.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const MODULE = resolve(ROOT, "bin", "lib", "keygate.sh");

const HOST = {
  providers: {
    greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
  },
};

const SANDBOX_FILES = {
  env: [".env", (v) => v],
  example: [".env.example", (v) => v],
  tuiRef: ["tui.mts", (v) => `const MODEL_REF = "${v}";\n`],
  baseline: ["models.json", (v) => JSON.stringify(v, null, 2) + "\n"],
};

function writeSandboxFiles(dir, opts) {
  Object.entries(SANDBOX_FILES).forEach(([opt, [name, render]]) => {
    if (opts[opt] !== null) writeFileSync(join(dir, ".sandcastle", name), render(opts[opt]));
  });
}

function writeSecretsStore(home, store) {
  const storeDir = join(home, ".sandcastle-secrets");
  mkdirSync(storeDir, { recursive: true });
  writeFileSync(join(storeDir, "providers.json"), JSON.stringify(store.providers ?? { version: 1, providers: { greenpt: { upstream: "https://api.greenpt.invalid/v1", port: 8081, apiKeyEnv: "GREENPT_API_KEY" } } }, null, 2) + "\n");
  if (store.keys !== null) {
    writeFileSync(join(storeDir, "provider-keys.env"), store.keys ?? "GREENPT_API_KEY=real-key-material-1\n");
    chmodSync(join(storeDir, "provider-keys.env"), 0o600);
  }
  if (store.forwards !== null) {
    writeFileSync(join(storeDir, "forwards.env"), store.forwards ?? "GH_TOKEN=real-token-1\n");
    chmodSync(join(storeDir, "forwards.env"), 0o600);
  }
}

function fixtureRepo({ host = HOST, env = null, example = null, tuiRef = null, baseline = null, store = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "keygate-"));
  const home = join(dir, "pihome");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify(host, null, 2) + "\n");
  writeFileSync(join(home, ".pi", "agent", "settings.json"), JSON.stringify({ defaultProvider: "greenpt", defaultModel: "glm-5.3-flash" }) + "\n");
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  copyProxyFamily(join(dir, ".sandcastle"));
  writeSandboxFiles(dir, { env, example, tuiRef, baseline });
  if (store !== null) writeSecretsStore(home, store);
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
    'printf "REF=%s\\n" "$MODEL_REF"',
    'printf "ENVF=%s\\n" "$ENV_FILE"',
    'printf "REQ=%s\\n" "$PK_REQUIRED_LIST"',
    'printf "MSRC=%s\\n" "$MODELS_SRC"',
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  return { r };
}

test("#131/#357: a fresh repo with no store warns-and-continues — no credential file is written, provisioning does not refuse", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `the store-absent posture must not refuse provisioning: ${r.stderr}`);
    assert.match(r.stdout, /no credential-proxy store at .* — the store is the one credential source; provisioning continues, launching does not\./);
    assert.match(r.stdout, /run bin\/bootstrap-store\.sh \(it prompts for the keys and writes the store, 0600, outside the repo/);
    assert.match(r.stdout, /bin\/migrate-proxy-stage1\.sh/, "the legacy-.env remedy is named");
    assert.match(r.stdout, /bin\/tui\.sh \/ bin\/afk\.sh refuse to launch until it is live/, "the fail-closed launch boundary is stated");
    assert.match(r.stdout, /key check OK: the credential-proxy store holds the credentials/, "the closing line prints on the store-absent path too");
    assert.ok(!existsSync(join(repo, ".sandcastle", ".env")), "#357: the key gate must never write a credential file");
    assert.ok(!existsSync(join(repo, ".sandcastle", ".env.example")), "#357: .env.example is deleted outright — the gate never recreates it");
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
      "# The sandbox's ONE GitHub credential — required: every provisioning",
      "# ships the AFK slice (github-issues tracker + bin/afk.sh), and git inside the",
      "# sandbox (push/fetch over HTTPS) rides this same token via the baked credential",
      "# helper. Use a FINE-GRAINED PAT, not a classic one and not gh CLI's gho_ token:",
      "#   https://github.com/settings/personal-access-tokens/new",
      "#   Repository access: only this repository",
      "#   Permissions: Issues = Read and write, Contents = Read AND write (git push)",
      "# Keep it scoped to this repo: it is the only credential the sandbox holds.",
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
    for (const line of [".env", "pi-sessions", ".image-build-hash", ".image-build-hash-afk", ".pi-state", ".pi-state-afk", "advisor.pick.json"]) {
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
    assert.match(r.stderr, /pass --model <provider\/id> to choose the provider explicitly/, "the remedy is spelled out");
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

test("#428: a provider-less models.json refuses before any parse or credential work", () => {
  const repo = fixtureRepo({ host: { providers: {} } });
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "an empty provider set must refuse");
    assert.match(r.stderr, /No providers in .*models\.json — the sandbox copies your provider set verbatim; add at least one provider, then re-run\./);
    assert.ok(!existsSync(join(repo, ".sandcastle", ".env")), "the refusal precedes any credential write");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#428: .gitignore idempotence — two runs, no duplicate lines, all eight entries present in order", () => {
  const repo = fixtureRepo({ env: VALID_ENV });
  try {
    const gitignore = join(repo, ".sandcastle", ".gitignore");
    const first = runPhase(repo);
    assert.equal(first.r.status, 0, `the first run must provision: ${first.r.stderr}`);
    const afterFirst = readFileSync(gitignore, "utf8");
    const second = runPhase(repo);
    assert.equal(second.r.status, 0, `the second run must stay green: ${second.r.stderr}`);
    assert.equal(readFileSync(gitignore, "utf8"), afterFirst, "the second run must not append a single line (grep-guard idempotence)");
    const lines = afterFirst.split("\n").filter((l) => l !== "");
    const entries = [".env", "pi-sessions", ".image-build-hash", ".image-build-hash-afk", ".pi-state", ".pi-state-afk", "models.json", "advisor.json"];
    assert.equal(lines.slice(0, entries.length).join("\n"), entries.join("\n"), "the eight entries are the file's head, in the gate's order, exactly once each");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131/#357: a missing provider key refuses via the store gate — one message naming the store, the paste remedy, and no values", () => {
  const repo = fixtureRepo({ store: { keys: "KAPITSA_API_KEY=other\n" } });
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "a store missing a named provider key must refuse");
    assert.match(r.stderr, /credential-proxy store at .* is missing one or more provider keys \(GREENPT_API_KEY\)/);
    assert.match(r.stderr, /paste the missing key\(s\) into .*provider-keys\.env as KEY=value unquoted/, "the paste remedy names the store file");
    assert.ok(!r.stderr.includes("real-key-material"), "values are never echoed");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#131/#357: GH_TOKEN keeps its separate refusal, store-shaped — the forwards.env demand fires when the value is absent", () => {
  const repo = fixtureRepo({ store: { forwards: "OBSIDIAN_API_KEY=obs-fixture\n" } });
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "a store without the GH_TOKEN forward must refuse (every provisioning ships the AFK slice)");
    assert.match(r.stderr, /GH_TOKEN is required for this launch but not supplied by .*forwards\.env/);
    assert.match(r.stderr, /the one source of the value in proxy mode/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#528 kg_report_providers relays the pk_parse notes — a keyless provider's note is printed through the info loop", () => {
  const dir = mkdtempSync(join(tmpdir(), "keygate-notes-"));
  try {
    const home = join(dir, "pihome");
    mkdirSync(join(home, ".pi", "agent"), { recursive: true });
    writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({
      providers: {
        greenpt: { baseUrl: "http://host.docker.internal:8001/v1", apiKey: "no key required", models: [{ id: "splash" }] },
      },
    }, null, 2) + "\n");
    const script = [
      "set -euo pipefail",
      `cd ${JSON.stringify(dir)}`,
      'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
      'info() { printf \'INFO: %s\\n\' "$*"; }',
      'warn() { :; }',
      `HOME=${JSON.stringify(home)}`,
      `MODELS_SRC=${JSON.stringify(join(home, ".pi", "agent", "models.json"))}`,
      `source ${JSON.stringify(MODULE)}`,
      'pk_parse "$MODELS_SRC"',
      'kg_report_providers > notes.txt 2> err.txt',
      "",
    ].join("\n");
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: process.env });
    assert.equal(r.status, 0, `report must pass: ${r.stderr}`);
    const notes = readFileSync(join(dir, "notes.txt"), "utf8");
    assert.match(notes, /^INFO: provider 'greenpt' is keyless \(sentinel "no key required"\)/m,
      "the keyless note reaches the info stream through the PK_NOTES loop");
    assert.equal(readFileSync(join(dir, "err.txt"), "utf8"), "", "no warnings on a clean keyless parse");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
