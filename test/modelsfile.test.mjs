// Seam: the installer's models-file phase (slice ④ of the installer split,
// #130 — the shape slices ①–③ proved in bin/lib/afkslice.sh,
// bin/lib/interactiveslice.sh and bin/lib/launchers.sh). The shared baked
// models.json work moves from bin/init-repo.sh into bin/lib/modelsfile.sh
// (installer-private: never shipped, never in the manifest), behind ONE
// entry function:
//
//   phase_models_file
//
// Explicit args in: none — the phase's inputs are the config globals
// (MODELS_SRC for the host config), documented in the module header. The
// orchestration is verbatim: pk_translate → the clean-classification re-parse
// of the copy (the #125 settled interface: PK_REFUSAL_TEXT) → pk_report →
// write-or-discard per PK_REPORT_WRITE → atomic replace (mv, never cp).
// Globals OUT are pinned by #96/#109: MODELS_FILE must survive the phase's
// return — the launchers' key-gate preflight names the staged file and the
// re-provisioning report reads it. There is NO build verdict (ADR-0007): the
// staged config is mounted at container start, not baked, so a provider or
// advisor edit never invalidates an image build — MODELS_BUILD_INVALIDATED
// and its --skip-build warning are gone.
//
// Offline proof: pure string work on fixture JSON (pk_translate is a node
// one-shot; pk_report a cmp/comm) — no docker, no npm registry.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MODULE = resolve(ROOT, "bin", "lib", "modelsfile.sh");

const HOST_CLEAN = {
  providers: {
    greenpt: { baseUrl: "https://api.greenpt.invalid/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    loop: { baseUrl: "http://127.0.0.1:8080/v1", apiKey: "${LOOP_API_KEY}", models: [{ id: "tx-local" }] },
    ll: { baseUrl: "http://169.254.1.5:9000", apiKey: "${LL_API_KEY}", models: [{ id: "tx-ll" }] },
    keyless: { baseUrl: "https://free.invalid", models: [{ id: "free-1" }] },
  },
};

function fixtureRepo({ host = HOST_CLEAN, baseline = false, legacy = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "modelsfile-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  writeFileSync(join(dir, "host-models.json"), JSON.stringify(host, null, 2) + "\n");
  if (baseline) writeFileSync(join(dir, ".sandcastle", "models.json"), JSON.stringify(host, null, 2) + "\n");
  if (legacy) writeFileSync(join(dir, ".sandcastle", "greenpt-models.json"), "{}\n");
  return dir;
}

function runPhase(repo, { host = "host-models.json" } = {}) {
  const script = [
    "set -euo pipefail",
    `cd ${JSON.stringify(repo)}`,
    'die() { printf \'%s\\n\' "ERROR: $*" >&2; exit 9; }',
    'info() { printf \'INFO: %s\\n\' "$*"; }',
    'warn() { printf \'WARN: %s\\n\' "$*"; }',
    `MODELS_SRC=${JSON.stringify(join(repo, host))}`,
    `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "modelsfile.sh"))}`,
    "phase_models_file",
    // The #96/#109 contract: MODELS_FILE must survive the phase's return —
    // the launchers' key-gate preflight and the report read it after the
    // phase returns. ADR-0007: no build verdict exists to read.
    'printf "MODELS_FILE=%s\\n" "$MODELS_FILE"',
    'if [[ -n "${MODELS_BUILD_INVALIDATED+x}" ]]; then echo "BUILD-VERDICT-PRESENT"; fi',
  ].join("\n");
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
  return { r };
}

test("#130: phase_models_file exists in the module — red until the phase lands", () => {
  assert.ok(existsSync(MODULE), "bin/lib/modelsfile.sh must exist (installer-private phase module)");
});

test("#130: the translated copy's bytes — translate+pick pipeline, loopback spliced, link-local untouched", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    const baked = readFileSync(join(repo, ".sandcastle", "models.json"), "utf8");
    const doc = JSON.parse(baked);
    assert.deepEqual(Object.keys(doc), ["providers"], "only {providers} is copied (top-level re-pick)");
    assert.deepEqual(Object.keys(doc.providers).sort(), ["greenpt", "keyless", "ll", "loop"]);
    assert.equal(doc.providers.loop.baseUrl, "http://host.docker.internal:8080/v1", "loopback host spliced; scheme/port/path preserved");
    assert.equal(doc.providers.ll.baseUrl, "http://169.254.1.5:9000", "link-local cannot be translated — verbatim");
    assert.equal(doc.providers.greenpt.apiKey, "${GREENPT_API_KEY}", "credentials pass verbatim (env-var references)");
    // Byte determinism: the copy equals the translate+pick pipeline's own
    // output for the same input (the module renders nothing bespoke).
    const again = spawnSync("bash", ["-c", [
      `source ${JSON.stringify(resolve(ROOT, "bin", "lib", "providerkeys.sh"))}`,
      `pk_translate ${JSON.stringify(join(repo, "host-models.json"))} /tmp/mf-exp.json`,
      `jq '{providers: .providers}' /tmp/mf-exp.json`,
    ].join("\n")], { encoding: "utf8" });
    assert.equal(again.status, 0, `pipeline replay failed: ${again.stderr}`);
    assert.equal(baked, again.stdout, "the baked copy must be byte-identical to translate+pick output");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#130: MODELS_FILE survives the phase's return (ADR-0007: no build verdict)", () => {
  const repo = fixtureRepo();
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.match(r.stdout, /^MODELS_FILE=\.sandcastle\/models\.json$/m, "MODELS_FILE must carry its installer value after the phase returns (#109)");
    assert.ok(!r.stdout.includes("BUILD-VERDICT-PRESENT"), "ADR-0007: models.json is not an image input — no build verdict may exist");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#130: verdict buckets honoured — first writes, unchanged discards, content change writes (no rebuild, ADR-0007)", () => {
  const repo = fixtureRepo();
  try {
    let { r } = runPhase(repo);
    assert.equal(r.status, 0, `first run must succeed: ${r.stderr}`);
    assert.match(r.stdout, /first copy-all run/, "the report must print on a first run");
    const first = readFileSync(join(repo, ".sandcastle", "models.json"), "utf8");
    assert.ok(!existsSync(join(repo, ".sandcastle", "models.json.new")), "no pending copy may survive a write verdict");

    // Re-run, same host set: PK_REPORT_WRITE=0 — the pending copy is
    // discarded, the baseline stays byte-identical.
    ({ r } = runPhase(repo));
    assert.equal(r.status, 0, `unchanged re-run must succeed: ${r.stderr}`);
    assert.match(r.stdout, /unchanged — provider set still/, "the report collapses to one line when nothing changed");
    assert.equal(readFileSync(join(repo, ".sandcastle", "models.json"), "utf8"), first, "a discard verdict must leave the baseline byte-identical");
    assert.ok(!existsSync(join(repo, ".sandcastle", "models.json.new")), "no pending copy may survive a discard verdict");

    // Changed host set: the copy is written; ADR-0007 says the consequence is
    // a next-launch effect, never an image rebuild.
    const changed = JSON.parse(JSON.stringify(HOST_CLEAN));
    changed.providers.extra = { baseUrl: "https://x.invalid", apiKey: "${EXTRA_API_KEY}", models: [{ id: "x-1" }] };
    writeFileSync(join(repo, "host-models.json"), JSON.stringify(changed, null, 2) + "\n");
    ({ r } = runPhase(repo));
    assert.equal(r.status, 0, `changed re-run must succeed: ${r.stderr}`);
    assert.match(r.stdout, /provider set changed|content changed/, "the report names the consequence");
    assert.match(r.stdout, /no image rebuild needed/, "ADR-0007: the report must say no rebuild is needed");
    assert.ok(JSON.parse(readFileSync(join(repo, ".sandcastle", "models.json"), "utf8")).providers.extra, "the changed copy must be written");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#130: the copy must classify clean before it replaces anything — a dirty host set dies, nothing is written", () => {
  const dirty = JSON.parse(JSON.stringify(HOST_CLEAN));
  dirty.providers.loop.apiKey = "sk-0123456789abcdef";
  const repo = fixtureRepo({ host: dirty });
  try {
    const { r } = runPhase(repo);
    assert.notEqual(r.status, 0, "a literal key in the translated copy must die (fail closed)");
    assert.match(r.stderr, /Generated models\.json failed the credential gate/, "the refusal must carry the gate wording");
    assert.ok(!existsSync(join(repo, ".sandcastle", "models.json")), "the dirty copy must never replace anything");
    assert.ok(!existsSync(join(repo, ".sandcastle", "models.json.new")), "the pending copy must be removed on refusal");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("#130: the re-parse rides the settled #125 interface (PK_REFUSAL_TEXT), not PK_VIOLATIONS", () => {
  const src = readFileSync(MODULE, "utf8");
  assert.match(src, /PK_REFUSAL_TEXT/, "the copy gate must consume PK_REFUSAL_TEXT (#125's settled form)");
  assert.ok(!/PK_VIOLATIONS/.test(src), "the copy gate must not touch the internal TSV bucket");
});

test("#130: legacy .sandcastle/greenpt-models.json migrates (removed, with the rename note)", () => {
  const repo = fixtureRepo({ legacy: true });
  try {
    const { r } = runPhase(repo);
    assert.equal(r.status, 0, `phase must succeed offline: ${r.stderr}`);
    assert.ok(!existsSync(join(repo, ".sandcastle", "greenpt-models.json")), "the legacy name must be removed (renamed to models.json, spec §3)");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
