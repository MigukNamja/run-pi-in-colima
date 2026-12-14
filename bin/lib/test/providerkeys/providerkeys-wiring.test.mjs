import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INSTALLER, KEYGATE, LAUNCHERS, OWNER, ROOT, SECRETS, TPL_AFK, TPL_TUI } from "./providerkeys-helpers.mjs";

test("the installer parses EVERY provider and the store gate consumes the derived names in ONE call (#357)", () => {
  const phase = readFileSync(KEYGATE, "utf8");
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(phase, /^source "\$KEYGATE_DIR\/providerkeys\.sh"/m, "the key-gate phase must source the parse owner");
  assert.match(phase, /pk_parse "\$MODELS_SRC" \\/, "the parse must be unscoped — every provider (copy-all)");
  assert.match(phase, /env_proxy_store_has_keys \$PK_REQUIRED_LIST/, "one combined store-gate call (#357: the store's provider-keys.env is the value source)");
  assert.ok(!phase.includes("env_require_provider_keys") && !phase.includes("env_require_key"), "#357: no .env demand remains in the key-gate phase");
  assert.ok(!src.includes("pk_parse \"$MODELS_SRC\" greenpt"), "no greenpt-scoped parse may remain (installer)");
  assert.ok(!phase.includes('pk_parse "$MODELS_SRC" greenpt'), "no greenpt-scoped parse may remain (phase)");
});

test("no credential template is written anywhere (#357: canonical_env_template is retired)", () => {
  const phase = readFileSync(KEYGATE, "utf8");
  const src = readFileSync(INSTALLER, "utf8");
  assert.ok(!phase.includes("canonical_env_template") && !src.includes("canonical_env_template"), "the template writer is gone from both installer and phase");
  assert.ok(!src.includes("ENV_TEMPLATE_EOF") && !phase.includes("ENV_TEMPLATE_EOF"), "the static heredoc is gone");
  assert.ok(!existsSync(resolve(ROOT, "bin", "lib", "envexample.sh")), "#357: envexample.sh is deleted from the shipped lib");
});

test("both launcher renders take no key-name argument (#357: the store derives the names)", () => {
  const src = readFileSync(LAUNCHERS, "utf8");
  const renderCall = (launcher) =>
    src.match(new RegExp(`render_template bin/${launcher}\\.sh[\\s\\S]*?\\|\\| die`))?.[0] ?? "";
  const afk = renderCall("afk");
  const tui = renderCall("tui");
  assert.ok(!afk.includes("PROVIDER_KEY_NAMES"), "afk.sh render must not bake a name list");
  assert.ok(!tui.includes("PROVIDER_KEY_NAMES"), "tui.sh render must not bake a name list");
  for (const [name, tpl] of [["afk.sh.tpl", readFileSync(TPL_AFK, "utf8")], ["tui.sh.tpl", readFileSync(TPL_TUI, "utf8")]]) {
    assert.match(tpl, /^launcher_preflight$/m, `${name} must call the shared preflight with no arguments`);
    assert.ok(!tpl.includes("__PROVIDER_KEY_NAMES__") && !tpl.includes("launcher_preflight GREENPT_API_KEY"), `${name} must not carry a key-name render arg`);
  }
  const lib = readFileSync(resolve(ROOT, "bin", "lib", "launcherlib.sh"), "utf8");
  assert.match(lib, /env_store_provider_key_names "\$PROXY_STORE_DIR\/providers\.json"/, "launcherlib.sh derives the sweep names from the store (#357)");
});

const pkRefusal = (fixtureJson, scope = []) => {
  const dir = mkdtempSync(join(tmpdir(), "pkrefusal-"));
  try {
    const f = join(dir, "models.json");
    writeFileSync(f, typeof fixtureJson === "string" ? fixtureJson : JSON.stringify({ providers: fixtureJson }));
    const rf = join(dir, "refusal.txt");
    const nf = join(dir, "notes.txt");
    const script =
      "set -euo pipefail\n" +
      'source "$LIB"\n' +
      'pk_parse "$1" ' + scope.map((s) => JSON.stringify(s)).join(" ") + '\n' +
      'printf \'%s\' "${PK_REFUSAL_TEXT-}" > "$2"\n' +
      'printf \'%s\' "${PK_NOTES-}" > "$3"\n';
    const r = spawnSync("bash", ["-c", script, "pk", f, rf, nf], {
      encoding: "utf8",
      env: { ...process.env, LIB: OWNER },
    });
    assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
    return { refusal: readFileSync(rf, "utf8"), notes: readFileSync(nf, "utf8") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const GREENPT_TENSORX = {
  greenpt: { baseUrl: "https://example.invalid", apiKey: "${GREENPT_API_KEY}", models: [] },
  tensorx: { baseUrl: "https://example.invalid", apiKey: "${TENSORX_API_KEY}", models: [] },
};

test("#125: pk_parse renders PK_REFUSAL_TEXT — one block per kind, module-owned wording", () => {
  const cases = [
    [{ greenpt: { apiKey: "" } }, /empty string/, /invalid_state — zero models/, /\$\{GREENPT_API_KEY\}/],
    [{ greenpt: { apiKey: "!op read" } }, /!command/, /INSIDE the sandbox/, /\$\{GREENPT_API_KEY\}/],
    [{ greenpt: { apiKey: "ollama" } }, /documented dummy/, /ollama/, /jq /],
    [{ greenpt: { apiKey: "${GH_TOKEN}" } }, /GH_TOKEN/, /must never name a provider key/],
    [{ greenpt: { apiKey: "${WRONG_API_KEY}" } }, /WRONG_API_KEY/, /must be \$\{GREENPT_API_KEY\}/, /never rewrites models\.json/],
    [{ greenpt: { apiKey: "sk-literal-key-1234567890" } }, /got: <redacted non-ref value>/, /never literal keys/],
  ];
  for (const [provs, ...fragments] of cases) {
    const { refusal } = pkRefusal(provs);
    assert.ok(refusal.length > 0, `PK_REFUSAL_TEXT must render for ${JSON.stringify(provs)}`);
    for (const frag of fragments) {
      assert.match(refusal, frag, `block for ${JSON.stringify(provs)} must match ${frag}`);
    }
  }
  const notRef = pkRefusal({ greenpt: { apiKey: "sk-literal-key-1234567890" } });
  assert.ok(!notRef.refusal.includes("sk-literal-key-1234567890"), "the declared value stays redacted");
  assert.ok(!notRef.refusal.includes("got: ${"), "no interpolated declared value");
});

test("#125: duplicate_name renders the #116 wording — both providers, name as a name; header stays caller-side", () => {
  const { refusal } = pkRefusal({
    greenpt: { apiKey: "${GREENPT_API_KEY}" },
    "green-pt": { apiKey: "${GREENPT_API_KEY}" },
  });
  assert.match(refusal, /providers greenpt and green-pt derive the same key name \$\{GREENPT_API_KEY\}/,
    "owner first, then the second provider, the shared NAME labeled as a key name");
  assert.ok(!refusal.includes("models.json credential violations"), "the die-header is the caller's, not the module's");
  assert.match(refusal, /give each provider its own/, "the fix line renders");
});

test("#125: the catch-all kinds render through the default arm, naming the class", () => {
  const { refusal } = pkRefusal({ "bad/name": { apiKey: "${GREENPT_API_KEY}" } });
  assert.match(refusal, /bad\/name/, "the provider is named");
  assert.match(refusal, /unknown violation 'provider_name'/, "the default arm names the kind");
  const mid = pkRefusal({ greenpt: { apiKey: "${GREENPT_API_KEY}", models: [{ id: "bad id" }] } });
  assert.match(mid.refusal, /unknown violation 'model_id'/, "model_id renders through the default arm");
  const absent = pkRefusal(GREENPT_TENSORX, ["ghost"]);
  assert.match(absent.refusal, /unknown violation 'absent_provider'/, "absent_provider renders through the default arm");
});

test("#125: PK_NOTES carries the soft lines; a clean file renders neither bucket", () => {
  const soft = pkRefusal({
    greenpt: { baseUrl: "https://example.invalid", apiKey: "no key required", models: [] },
    tensorx: { baseUrl: "https://example.invalid", models: [] },
  });
  assert.match(soft.notes, /provider 'greenpt' is keyless \(sentinel "no key required"\)/);
  assert.match(soft.notes, /provider 'tensorx' declares NO credential/);
  assert.equal(soft.refusal, "", "soft shapes are not refusals");
  const clean = pkRefusal(GREENPT_TENSORX);
  assert.equal(clean.refusal, "", "clean ⇔ empty refusal text");
  assert.equal(clean.notes, "", "clean ⇔ empty notes");
});

test("#125: the installer prints, the module renders — the per-kind case labels leave init-repo.sh", () => {
  const phase = readFileSync(KEYGATE, "utf8");
  const src = readFileSync(INSTALLER, "utf8");
  assert.ok(phase.includes("models.json credential violations — refusing to continue"), "the header stays the gate's policy statement (now in the key-gate phase)");
  for (const kind of ["empty_credential", "command_credential", "blessed_literal", "gh_token_key", "noncanonical_name", "duplicate_name", "not_ref"]) {
    assert.ok(!src.includes(`      ${kind})`), `violation class ${kind} must have left the installer (module-owned now)`);
  }
  assert.match(phase, /die "models\.json credential violations[^(]*\(\$PK_REFUSAL_TEXT\)"|:\$PK_REFUSAL_TEXT"/, "the refusal dies on the module-rendered text");
  assert.ok(!src.includes('printf \'%s\' "$PK_VIOLATIONS"'), "the generated-copy gate reads PK_REFUSAL_TEXT, not the TSV");
  assert.match(phase, /for PK_NOTE in \$PK_NOTES|\$PK_NOTES/, "the soft lines print from PK_NOTES");
});

test("the container smokes verify the entrypoint wrapper, not a baked config", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const ibuild = readFileSync(resolve(ROOT, "bin", "lib", "image", "interactivebuild.sh"), "utf8");
  assert.ok(!src.includes("providers.greenpt"), "no provider-name probe may remain in the smokes");
  assert.ok(!src.includes('cmp -s - "$MODELS_FILE"'), "no baked-config byte-compare may remain (config is mounted, not baked)");
  assert.match(ibuild, /test -x \/usr\/local\/bin\/sandcastle-entrypoint\.sh/, "smokes must assert the baked entrypoint wrapper");
  assert.match(ibuild, /test ! -e \/home\/agent\/\.pi\/agent\/models\.json/, "smokes must assert the config dir is empty (nothing baked)");
});


test("the owner over a models.json renders the committed launchers byte-identically", () => {
  const fixture = JSON.stringify({
    providers: {
      greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
      kapitsa: { api: "openai-completions", baseUrl: "http://host.docker.internal:8001/v1", apiKey: "${KAPITSA_API_KEY}", models: [{ id: "qwen3.8-27b" }] },
      tensorx: { baseUrl: "https://api.tensorx.invalid/v1", apiKey: "${TENSORX_API_KEY}", models: [{ id: "tensorx-1" }] },
    },
  });
  const fixDir = mkdtempSync(join(tmpdir(), "selfhost-"));
  const fixFile = join(fixDir, "models.json");
  writeFileSync(fixFile, fixture);
  try {
  const r = spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail\n' +
      'cd "$1"\n' +
      'FIX="$2"\n' +
      'SCRATCH="$(mktemp -d)"\n' +
      'trap \'rm -rf "$SCRATCH"\' EXIT\n' +
      'source bin/lib/slice/render.sh\n' +
      'source bin/lib/providerkeys.sh\n' +
      'pk_parse "$FIX"\n' +
      '[[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "fixture models.json is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }\n' +
      'render_template "$SCRATCH/afk.sh.rendered" bin/lib/slice/tpl/afk.sh.tpl\n' +
      'render_template "$SCRATCH/tui.sh.rendered" bin/lib/slice/tpl/tui.sh.tpl\n' +
      'cmp "$SCRATCH/afk.sh.rendered" bin/afk.sh && cmp "$SCRATCH/tui.sh.rendered" bin/tui.sh\n',
      "selfhost", ROOT, fixFile,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `self-host render diverged: ${r.stderr}`);
  } finally {
    rmSync(fixDir, { recursive: true, force: true });
  }
});

const GATE_SCRIPT =
  'set -euo pipefail\n' +
  'source "$1"\n' +
  'source "$2"\n' +
  'F="$3"\n' +
  'if [[ -z "${4:-}" ]]; then pk_translate "$F" "$F.copy" >/dev/null; F="$F.copy"; fi\n' +
  'GATE_VIOLS="$( { pk_parse "$F" >/dev/null 2>&1 || echo "__pk_parse_failed__"; printf \'%s\' "$PK_REFUSAL_TEXT"; } )" \\\n' +
  '  || GATE_VIOLS="__pk_parse_failed__"\n' +
  'if secret_literal_in "$F" || [[ -n "$GATE_VIOLS" ]]; then\n' +
  '  echo "REFUSE"; printf \'%s\' "$GATE_VIOLS"\n' +
  'else\n' +
  '  echo "PASS"\n' +
  '  pk_parse "$F" >/dev/null\n' +
  '  printf \'KEYLESS=%s REQUIRED=%s\' "$(printf \'%s\' "$PK_KEYLESS" | paste -sd , -)" "$PK_REQUIRED_LIST"\n' +
  'fi\n';

function copyGateDir() {
  const dir = mkdtempSync(join(tmpdir(), "copygate-"));
  const providers = {
    greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
    splash:  { baseUrl: "http://127.0.0.1:8001/v1", apiKey: "no key required", models: [{ id: "unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M" }] },
    tensorx: { baseUrl: "https://api.tensorx.ai/v1", apiKey: "${TENSORX_API_KEY}", models: [{ id: "z-ai/glm-5.3-flash" }] },
  };
  const run = (name, doc, direct) => {
    const f = join(dir, name);
    writeFileSync(f, typeof doc === "string" ? doc : JSON.stringify(doc, null, 2));
    return spawnSync("bash", ["-c", GATE_SCRIPT, "gate", OWNER, SECRETS, f, direct ? "direct" : ""], { encoding: "utf8" });
  };
  return { dir, run, providers };
}

test("the copy gate passes the keyless sentinel and refuses a generic literal by the parse owner (#95)", () => {
  const { dir, run, providers } = copyGateDir();
  try {
    const good = run("good.json", { providers });
    assert.equal(good.status, 0, `gate must pass the sentinel-bearing copy: ${good.stderr}`);
    assert.match(good.stdout, /^PASS/, "a sentinel-bearing translated copy must pass the gate");
    assert.match(good.stdout, /KEYLESS=splash/, "the copy still classifies splash as keyless");
    assert.match(good.stdout, /REQUIRED=GREENPT_API_KEY TENSORX_API_KEY/, "the copy still requires exactly the two declared keys");
    const copy = JSON.parse(readFileSync(join(dir, "good.json.copy"), "utf8"));
    assert.equal(copy.providers.splash.apiKey, "no key required", "the sentinel survives into the copy verbatim");
    assert.equal(copy.providers.splash.baseUrl, "http://host.docker.internal:8001/v1", "the copy is the translated one");

    const literal = run("literal.json", { providers: { ...providers, tensorx: { ...providers.tensorx, apiKey: "hunter2" } } });
    assert.equal(literal.status, 0, "the gate must complete, not die under set -e (condition-driven capture)");
    assert.match(literal.stdout, /^REFUSE/, "a generic literal apiKey must be refused");
    assert.match(literal.stdout, /tensorx.*NOT an env-var reference/, "the refusal names the provider and the parse owner's class (#125: rendered verdict, not the TSV)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the copy gate refuses every realistic key shape and a $-prefixed non-reference (#95)", () => {
  const { dir, run, providers } = copyGateDir();
  try {
    for (const key of ["sk-proj-4fY9xQ2mLp8TnRvKwZ3aBcDd", "ghp_16CharactersXx", "github_pat_11ABCDEFG0aA", "xoxb-123456789012", "AKIAIOSFODNN7EXAMPLE"]) {
      const shaped = run("shaped.json", { providers: { ...providers, tensorx: { ...providers.tensorx, apiKey: key } } });
      assert.match(shaped.stdout, /^REFUSE/, `a realistic literal key (${key.slice(0, 10)}…) must be refused by the gate`);
    }

    const dollar = run("dollar.json", { providers: { ...providers, tensorx: { ...providers.tensorx, apiKey: "$1x not a ref" } } });
    assert.match(dollar.stdout, /^REFUSE/, "a $-prefixed non-reference must be refused (the old matcher was blind to it)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the copy gate fails closed on an unparseable copy, by the parse-failure marker (#95)", () => {
  const { dir, run } = copyGateDir();
  try {
    const broken = run("broken.json", "this is not json\n", true);
    assert.equal(broken.status, 0, "the marker path must complete, not abort the run");
    assert.match(broken.stdout, /^REFUSE/, "an unparseable copy must refuse (fail closed)");
    assert.match(broken.stdout, /__pk_parse_failed__/, "the parse-failure marker fires");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
