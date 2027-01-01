import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const DEFAULT_SETTINGS = { defaultProvider: "greenpt", defaultModel: "glm-5.3-flash" };

function fixtureRepo({ host = HOST, settings = DEFAULT_SETTINGS } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "keygate-derive-"));
  const home = join(dir, "pihome");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify(host, null, 2) + "\n");
  if (settings !== null) writeFileSync(join(home, ".pi", "agent", "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings) + "\n");
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  copyProxyFamily(join(dir, ".sandcastle"));
  return dir;
}

function runPhase(repo, { model = "", explicit = "1" } = {}) {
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
  ].join("\n");
  const scriptFile = join(repo, ".phase.sh");
  writeFileSync(scriptFile, script);
  const r = spawnSync("bash", [scriptFile], { encoding: "utf8" });
  return { r };
}

test("the default model is derived from the host settings.json when --model is absent", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo, { model: "stale-default-9", explicit: "0" });
    assert.equal(r.status, 0, `the derived default must not refuse: ${r.stderr}`);
    assert.match(r.stdout, /model: derived greenpt\/glm-5\.3-flash from the host pi config/, "the derivation names its source");
    assert.match(r.stdout, /^REF=greenpt\/glm-5\.3-flash$/m, "the resolved reference is the derived pair, not the stale initial value");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a host with no derivable default refuses before any provisioning — the remedy is pi's settings or --model", () => {
  for (const settings of [null, "{{{ not json", { defaultProvider: "greenpt" }, { defaultModel: "glm-5.3-flash" }]) {
    const repo = fixtureRepo({ settings });
    try {
      const { r } = runPhase(repo, { explicit: "0" });
      assert.notEqual(r.status, 0, `settings ${JSON.stringify(settings)} must refuse`);
      assert.match(r.stderr, /No default model to launch with/, "the refusal names the missing default");
      assert.match(r.stderr, /settings\.json defaultProvider \+ defaultModel/, "the remedy names pi's settings");
      assert.match(r.stderr, /pass --model <provider\/id>/, "the remedy names --model");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }
});

test("an explicit --model wins over the host default", () => {
  const host = {
    providers: {
      greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }, { id: "kimi-k3.1-pro" }] },
    },
  };
  const repo = fixtureRepo({ host });
  try {
    const { r } = runPhase(repo, { model: "greenpt/kimi-k3.1-pro", explicit: "1" });
    assert.equal(r.status, 0, `the explicit choice must provision: ${r.stderr}`);
    assert.match(r.stdout, /^REF=greenpt\/kimi-k3\.1-pro$/m, "the explicit model is the resolved reference");
    assert.ok(!r.stdout.includes("model: derived"), "an explicit run never announces a derivation");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a derived reference the copied set lacks is refused by the model gate", () => {
  const repo = fixtureRepo({ settings: { defaultProvider: "greenpt", defaultModel: "nope-9" } });
  try {
    const { r } = runPhase(repo, { explicit: "0" });
    assert.notEqual(r.status, 0, "an unresolvable derived default must stop");
    assert.match(r.stderr, /provider 'greenpt' has no copied model id 'nope-9'/, "the model gate's own refusal fires on the derived reference");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});