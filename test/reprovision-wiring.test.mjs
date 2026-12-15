import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INSTALLER, PHASE, AFK_RENDERBUILD, KEYGATE, ROOT } from "./reprovision-fixture.mjs";

test("installer wiring: --model is marked explicit; the removed-provider guard stops before provisioning", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(src, /--model\)           need_value "\$@"; MODEL="\$2"; MODEL_EXPLICIT=1/, "--model must set MODEL_EXPLICIT=1");
  assert.match(phase, /PREV_MODEL_REF="\$\(pk_prev_model_ref "\$REPO\/.sandcastle\/tui\.mts"\)"/, "the previous binding is read from the baked tui.mts");
  assert.match(phase, /"\$MODEL_EXPLICIT" -eq 0/, "the guard fires only when --model was NOT passed (an explicit model is a deliberate re-choice)");
  assert.match(phase, /which the copied set no longer has \u2014 copied providers and ids:/, "the refusal names the copied providers and ids");
  assert.match(phase, /pass --model <provider\/id> to choose the provider explicitly/, "the remedy is spelled out");
  const gateAt = src.indexOf("phase_key_gate");
  const provAt = src.indexOf("phase_models_file");
  assert.ok(gateAt > -1 && provAt > gateAt, "the key gate must stop before provisioning");
});
test("installer wiring: the models-file phase precedes the AFK-slice phase in the provisioning order", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const modelsAt = src.indexOf("phase_models_file");
  const afkAt = src.indexOf("phase_afk_slice");
  assert.ok(modelsAt > -1 && afkAt > modelsAt, "slice ④ (models file) must run before slice ① (AFK slice)");
});
test("installer wiring: stale keys are warned and left; the env file is never written to on that path", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(phase, /pk_stale_env "\$ENV_FILE" "\$PK_REQUIRED_LIST" "\$REPO\/.sandcastle\/models\.json"/);
  assert.match(phase, /is still in \$ENV_FILE but no copied provider declares it \(the previous models\.json required it\) \u2014 left as-is/);
  assert.match(phase, /pk_stale_store_report "\$\(env_proxy_store_dir\)\/provider-keys\.env" "\$PK_REQUIRED_LIST" warn/, "#683: the store-side report resolves the store through env_proxy_store_dir — never a hardcoded home path");
  const block = phase.slice(phase.indexOf("pk_stale_env"), phase.indexOf("if env_proxy_store_live"));
  assert.ok(!/\$\{?ENV_FILE\}?\s*(>|>>)/.test(block), "the stale-report block must never write $ENV_FILE");
  const staleAt = phase.indexOf("pk_stale_env");
  const storeAt = phase.indexOf("pk_stale_store_report");
  const gateAt = phase.indexOf("kg_proxy_gate_checks", phase.indexOf("if env_proxy_store_live"));
  assert.ok(staleAt > -1 && gateAt > staleAt, "the stale report must precede the store gate (#357: the store's provider-keys.env, not .env, is the key source)");
  assert.ok(storeAt > staleAt && gateAt > storeAt, "#683: the store-side report sits after the .env report, still before the store gate");
});
test("installer wiring: phase_models_file reports via pk_report and honors its verdict", () => {
  const src = readFileSync(PHASE, "utf8");
  assert.match(src, /pk_report "\$MODELS_FILE" "\$MODELS_FILE\.new"/, "the baseline is read just before it is rewritten");
  assert.match(
    src,
    /if \[\[ "\$PK_REPORT_WRITE" == "1" \]\]; then\n  mv "\$MODELS_FILE\.new" "\$MODELS_FILE"/,
    "the write decision keys off the report's write verdict — a first copy-all run must write (#96)",
  );
  assert.match(src, /done <<< "\$PK_REPORT_TEXT"/, "the report always prints");
  assert.ok(!src.includes("MODELS_BUILD_INVALIDATED"), "the build verdict must be gone (config is mounted, not baked)");
  for (const gone of ["matches host config (unchanged)", "host config changed — image rebuild required", "generated from host config", "invalidates the image build"]) {
    assert.ok(!src.includes(gone), `the stale report line must be replaced: "${gone}"`);
  }
});

test("models.json is never an image input: the build hashes cover the Dockerfile + entrypoint only", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const afkPhase = readFileSync(AFK_RENDERBUILD, "utf8");
  const ibuild = readFileSync(resolve(ROOT, "bin", "lib", "image", "interactivebuild.sh"), "utf8");
  const lib = readFileSync(resolve(ROOT, "bin", "lib", "image", "imagebuild.sh"), "utf8");
  assert.match(afkPhase, /image_hash_compute "\$AFK_DF" \.sandcastle\/entrypoint\.sh/, "AFK hash: Dockerfile.afk + entrypoint.sh");
  assert.match(lib, /image_hash_compute "\$df" \$\{epi:\+"\$epi"\}/, "the delegated hash covers the caller's dockerfile + entrypoint (image_ensure, empty epi skipped)");
  assert.ok(!/image_hash_compute [^\n]*models\.json/.test(src + afkPhase + ibuild + lib), "no hash input may name models.json");
  for (const tpl of ["bin/lib/slice/tpl/afk.sh.tpl", "bin/lib/slice/tpl/tui.sh.tpl"]) {
    const lsrc = readFileSync(resolve(import.meta.dirname, "..", tpl), "utf8");
    assert.ok(!/image_hash_compute[^\n]*models\.json/.test(lsrc) && !/H_INPUTS=\([^\n]*MODELS/.test(lsrc), `${tpl}: config must not be a launcher hash input`);
  }
});

test("MODELS_FILE survives the models-file phase: downstream reads still work after the function returns", () => {
  const dir = mkdtempSync(join(tmpdir(), "reprov-scope-"));
  writeFileSync(join(dir, "models.json"), JSON.stringify({
    providers: {
      greenpt: { baseUrl: "https://a.invalid", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    },
  }));
  try {
    const r = spawnSync(
      "bash",
      [
        "-c",
        [
          'set -euo pipefail',
          '[[ -d .sandcastle ]] || mkdir -p .sandcastle',
          'source "$BINLIB/providerkeys.sh"',
          'source "$BINLIB/secretgate.sh"',
          'info() { printf \'%s\\n\' "$*"; }',
          'warn() { printf \'WARN: %s\\n\' "$*"; }',
          'die() { printf \'DIE: %s\\n\' "$*"; exit 78; }',
          'PK_REFUSAL_TEXT=""',
          'sed -n "/^phase_models_file() {/,/^}$/p" "$1" > .fn.sh',
          '[[ -s .fn.sh ]] || { echo "harness: function extraction failed" >&2; exit 64; }',
          'source .fn.sh',
          'MODELS_SRC="$2"',
          'phase_models_file',
          'if [[ -n "${MODELS_FILE+x}" ]]; then',
          '  printf \'AFTER=%s\\n\' "$MODELS_FILE"',
          'else',
          '  echo "SCOPE-FAIL: MODELS_FILE is not set after phase_models_file returned"',
          '  exit 70',
          'fi',
        ].join("\n"),
        "reprov-scope",
        PHASE,
        join(dir, "models.json"),
      ],
      {
        encoding: "utf8",
        cwd: dir,
        env: { ...process.env, BINLIB: resolve(ROOT, "bin", "lib"), RPI_PROXY_STORE_DIR: join(dir, "no-store") },
      },
    );
    assert.equal(
      r.status, 0,
      `the installer\'s scope contract is broken (stderr: ${r.stderr.trim()}); stdout: ${r.stdout.trim()}`,
    );
    assert.match(r.stdout, /^AFTER=\.sandcastle\/models\.json$/m, "the models.json path must survive the function return with its installer value");
    assert.ok(existsSync(join(dir, ".sandcastle", "models.json")), "a first copy-all run must leave the generated models.json behind (the image build\'s COPY input)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const src = readFileSync(INSTALLER, "utf8") + "\n" + readFileSync(PHASE, "utf8");
  assert.ok(!/local [^\n]*MODELS_FILE/.test(src), "MODELS_FILE must stay global (the installer reads it after phase_models_file returns, #130)");
});
