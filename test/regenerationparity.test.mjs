// #270 — regeneration parity guard: the tracked .sandcastle/main.mts must be
// BYTE-IDENTICAL to what the installer's regeneration path emits.
//
// The bug class this closes (#260/#269): #260 (a2dd00c) hand-inserted a line
// into the tracked .sandcastle/main.mts that the regeneration path (pinned
// stock scaffold + parameterize pass + #260 wiring pass, driven by
// bin/init-repo.sh's provision_afk_slice → phase_afk_slice) never emits.
// Nothing failed — no test compared the tracked file against regeneration
// output — so the drift surfaced only as a recurring dirty tree that got
// stashed twice before #269 (e0cc096) removed the line. The pre-existing
// byte pins test the pass programs against HAND-WRITTEN stand-ins
// (test/afkslice.test.mjs's EXPECTED_MAIN, test/afklock.test.mjs's wiring
// pins) — they prove what the passes emit, never that the tracked bytes ARE
// that output. This guard swaps in the real stock scaffold and closes the
// gap: any future hand edit to the tracked file that regeneration would not
// reproduce fails here (and in CI) instead of surfacing as stash noise days
// later.
//
// What it runs (offline — no network, no daemon, no gh):
//   1. the PINNED stock init — the @ai-hero/sandcastle devDependency
//      (version pinned by package-lock; a bump is a deliberate lockfile act
//      and this guard flags any scaffold drift it causes) — with the
//      installer's exact provision_afk_slice invocation: --agent pi
//      --sandbox docker --template blank --issue-tracker github-issues
//      --model glm-5.3-flash --create-label true --build-image false
//      --install-template-deps false, into a tmp dir. main.mts is
//      byte-identical across --install-template-deps true/false (the flag
//      only drives a zod npm-install in the scratch dir; measured on the
//      pinned CLI), so false keeps the suite offline;
//   2. the REAL phase_afk_slice over the real init output — the cp, the
//      parameterize pass, the #260 wiring pass, the anchor verification and
//      the strip-types syntax check — with the installer's config globals,
//      in a fixture repo dir (the test/afkslice.test.mjs harness pattern:
//      docker/gh/pi PATH stubs, SKIP_BUILD=1);
//   3. byte-equality of the regenerated .sandcastle/main.mts against the
//      tracked file.
//
// The pass parameters, and where each comes from:
//   - MODEL/THINKING/TRACKER — the installer's defaults (bin/init-repo.sh;
//     the values this repo's provisioning ran with);
//   - MODEL_REF + PK_REQUIRED_LIST — derived at test time by the parse
//     owner (bin/lib/providerkeys.sh's pk_parse/pk_model_ref — the same
//     functions phase_key_gate runs) over the machine-local
//     .sandcastle/models.json when present (the last provisioning's staged
//     copy — exactly what main.mts's delete lines were derived from; it
//     only ever changes when the installer runs, and the same run
//     regenerates main.mts, so the two cannot drift through it), else
//     test/fixtures/models.json — the suite's established fallback
//     (test/keygate.test.mjs, test/envcheck.test.mjs,
//     test/herdrrelease.test.mjs). A re-provision whose provider set moved
//     away from the committed fixture reds CI until the fixture is updated
//     — the same deliberate re-bless ritual the frozen goldens demand;
//   - IMAGE_AFK — the installer derives it from the PROVISIONING
//     directory's basename, which no clone can re-derive; frozen like the
//     provisioning-time constants in test/templategolden.test.mjs ("this
//     repo's last provisioning"). A provisioning from a differently-named
//     directory (or a deliberate image-tag change) re-blesses this constant
//     in the same act as the tracked main.mts it produced.
//
// Why there is no second guard for the interactive slice (#270's design
// question): main.mts is the ONLY regenerated artifact whose bytes come
// from the EXTERNAL stock scaffold plus the two awk passes. Everything the
// interactive slice regenerates (tui.mts, both Dockerfiles, the launchers,
// the herdr payloads, entrypoint.sh) is template-rendered from
// checkout-owned bin/lib/tpl files, and its regeneration parity is already
// pinned live-copy by test/templategolden.test.mjs (frozen goldens +
// live-copy convergence) and test/interactiveslice.test.mjs. One guard here
// closes the only gap; a second would re-pin what templategolden already
// pins. (.sandcastle/prompt.md is stock-derived but written only-if-absent
// and user-owned after the first provision — deliberately not guarded.)
//
// Runtime (accepted per #270): ONE stock init + ONE phase run per suite
// execution, module-cached across this file's tests — a few seconds on top
// of the fixture suites. A red here means: the tracked file carries a hand
// edit regeneration does not reproduce (#260's class) — make the change in
// the passes (bin/lib/afkslice.sh's wiring program or
// bin/lib/parameterize.awk), or re-run bin/init-repo.sh and commit ITS
// output; hand edits do not survive regeneration. No skips: CI's no-skip
// verdict (#139) refuses them — a missing devDependency install or models
// source fails loudly instead.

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

// The installer's defaults (bin/init-repo.sh) — the values this repo's
// provisioning ran with.
const MODEL = "glm-5.3-flash";
const THINKING = "medium";
const TEMPLATE = "blank";
const TRACKER = "github-issues";
// The provisioning-dir-derived image tag — frozen like templategolden's
// provisioning-time constants (see the header for why no clone can derive it).
const IMAGE_AFK = "sandcastle:run-pi-in-colima-afk";

// The models source: the machine-local staged copy when present (the exact
// input the tracked delete lines were derived from), else the committed
// fixture (fresh clone/CI) — the suite's established precedence.
const MODELS_SRC = [
  resolve(ROOT, ".sandcastle", "models.json"),
  resolve(ROOT, "test", "fixtures", "models.json"),
].find((p) => existsSync(p));

// firstDiffLine TRACKED REGENERATED — a diagnosable one-diff hunk for the
// guard's failure message (the guard compares whole files; a bare
// "bytes differ" would send the next hand editor straight to cmp).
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

// regenerateMain — run the real regeneration path ONCE per suite execution
// and cache the produced bytes. Every leg asserts its own exit status so a
// broken leg names itself instead of surfacing as a confusing byte mismatch.
let cachedRegeneration = null;

function regenerateMain() {
  if (cachedRegeneration) return cachedRegeneration;

  assert.ok(existsSync(TRACKED_MAIN),
    ".sandcastle/main.mts is missing from the checkout — it is a tracked scaffold artifact; restore it (git checkout -- .sandcastle/main.mts)");
  assert.ok(existsSync(SC_CLI),
    "@ai-hero/sandcastle is not installed — run npm install (or npm ci) first; the guard drives the real stock CLI (#270)");
  assert.ok(MODELS_SRC,
    "no models source — neither .sandcastle/models.json nor test/fixtures/models.json exists; the guard derives MODEL_REF/PK_REQUIRED_LIST the way the installer's key gate does");

  const dir = mkdtempSync(join(tmpdir(), "regenparity-"));
  try {
    const repo = join(dir, "repo");
    const initDir = join(dir, "init");
    const stub = join(dir, "stub");
    mkdirSync(join(repo, ".sandcastle"), { recursive: true });
    mkdirSync(initDir, { recursive: true });
    mkdirSync(stub, { recursive: true });
    // The fixture repo needs only what the phase touches directly: a
    // package.json (npm-scripts ensure) and the .sandcastle/ dir the §6 gate
    // would have created. docker/gh fail loudly (the phase's label step and
    // SKIP_BUILD path both tolerate it — measured), pi fakes a fixed version
    // so the Dockerfile render is host-independent (it does not feed
    // main.mts).
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "regenparity-fixture", version: "0.0.0", private: true }, null, 2) + "\n");
    for (const name of ["docker", "gh"]) writeFileSync(join(stub, name), "#!/bin/sh\nexit 1\n");
    writeFileSync(join(stub, "pi"), "#!/bin/sh\necho 9.9.9\n");
    for (const name of ["docker", "gh", "pi"]) chmodSync(join(stub, name), 0o755);
    const env = { ...process.env, PATH: `${stub}:${process.env.PATH}` };

    // 1) the pinned stock init — the installer's exact provision_afk_slice
    //    invocation (every choice flag passed; non-interactive by contract).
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

    // 2) MODEL_REF + PK_REQUIRED_LIST — the parse owner, exactly as
    //    phase_key_gate derives them (pk_parse then pk_model_ref).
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

    // 3) the real phase over the real init output — the same call the
    //    installer's provision_afk_slice makes, with the same config globals
    //    (harness prelude after test/afkslice.test.mjs's runPhase).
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
  // a2dd00c's shape: a line inserted into the tracked file that the passes
  // never emit. The perturbed copy is derived from the TRACKED file and
  // compared against the INDEPENDENT regeneration output, so a comparison
  // bug that made the guard self-compare could not satisfy this either.
  const perturbed = Buffer.from([
    trackedLines[0],
    "// hand-inserted drift the regeneration path never emits (the a2dd00c shape)",
    ...trackedLines.slice(1),
  ].join("\n"), "utf8");
  assert.ok(!perturbed.equals(regenerateMain()),
    "a one-line hand insert byte-equalled the regeneration output — the guard's comparison cannot detect #260-class drift");
});
