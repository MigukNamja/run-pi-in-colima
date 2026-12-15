/**
 * The wiring pins: both launcher templates call the shared preflight in the
 * pinned order, the parse-owner refusals stay module-owned (#56/#90/#91),
 * the installer ships the module, and bin/afk.sh stays in template lockstep.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AFK, INSTALLER, KEYGATE, LIB_AGREE, LIB_VALUE, OWNER_PARSE, OWNER_REFUSE, TPL_AFK, TPL_TUI } from "./envcheck-helpers.mjs";
import { renderableModelsFiles } from "../../../harness/lib/modelsmodes.mjs";

test("#126/#357: both launcher templates call the no-arg shared preflight, which owns the module-check order — no hand-copied blocks", () => {
  const seq = [
    /\[\[ ! -f "\$PROXY_STORE_DIR\/providers\.json" \]\]/,
    /node \.sandcastle\/proxylifecycle\/proxylifecycle\.mjs check/,
    /env_check_permissions "\$ENVF"/,
    /env_store_provider_key_names "\$PROXY_STORE_DIR\/providers\.json"/,
    /env_refuse_proxy_provider_env_entries "\$ENVF" "\$MODELS" \$PROVIDER_KEYS/,
    /env_refuse_proxy_valued_nonprovider_entries "\$ENVF" "\$FWD" \$PROVIDER_KEYS/,
    /env_refuse_proxy_provider_forward_entries "\$FWD" \$PROVIDER_KEYS/,
    /env_require_forward "\$FWD" GH_TOKEN/,
    /env_check_forward_names "\$ENVF" "\$FWD"/,
    /env_assert_key_agreement "\$MODELS"/,
  ];
  const lib = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "launcherlib.sh"), "utf8");
  let last = -1;
  for (const re of seq) {
    const i = lib.search(re);
    assert.ok(i > last, `launcherlib.sh must call the store gate → proxylifecycle check → optional .env perms → store-derived key names → the three refusals → GH_TOKEN forward demand → forward-names gate → key agreement, in that order (missing: ${re})`);
    last = i;
  }
  assert.ok(lib.includes("bin/bootstrap-store.sh") && lib.includes("bin/migrate-proxy-stage1.sh"), "#357: the store-absent refusal names both remedies");
  assert.ok(!lib.includes("env_require_provider_keys") && !lib.includes("env_require_launcher_keys"), "#357: the deleted legacy gates are gone from the shared preflight");
  assertLauncherTemplate(TPL_AFK);
  assertLauncherTemplate(TPL_TUI);
});

function assertLauncherTemplate(tpl) {
  const src = readFileSync(tpl, "utf8");
  assert.ok(/^launcher_preflight$/m.test(src), `${tpl} must delegate the preflight to launcherlib with no arguments (the store is the one source; #357)`);
  assert.ok(!/launcher_preflight [A-Z_]/.test(src), `${tpl} must not pass key names to the preflight (#357)`);
  for (const gone of ["env_warn_perms", "EMPTY_KEYED", "DECLARED=", "BAD_BAKED", "FORWARD_EXCLUDE", "__PROVIDER_KEY_NAMES__"]) {
    assert.ok(!src.includes(gone), `${tpl} must not keep the hand-copied ${gone} block — the module owns the check (#126, #357)`);
  }
}

test("M9→#91: the parse owner renders the canonical-family refusals (#125: module-owned)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const owner = readFileSync(OWNER_REFUSE, "utf8");
  assert.match(owner, /noncanonical_name/, "the family rule must be owned by the parse module");
  assert.ok(!owner.includes("PK_SUPPORTED_NAME"), "the single-supported-name constant is gone (#91)");
  assert.match(owner, /derived from the provider name/, "the module's render explains the derivation");
  assert.match(readFileSync(KEYGATE, "utf8"), /:\$PK_REFUSAL_TEXT"/, "the key-gate phase dies on the module-rendered verdict (#125, #131)");
});

test("env-ref parse is module-owned (#56, #90, #91): no hand-copied regex+sed pair remains", () => {
  const installer = readFileSync(INSTALLER, "utf8");
  const afk = readFileSync(AFK, "utf8");
  const owner = readFileSync(OWNER_PARSE, "utf8");
  assert.match(owner, /env_var_ref_name/, "the parse owner must classify refs via env_var_ref_name");
  assert.ok(!afk.includes("env_var_ref_name"), "afk.sh must not classify refs itself (#126: the module's agreement check owns the shape)");
  for (const [name, src] of [["installer", installer], ["afk.sh", afk]]) {
    assert.ok(!src.includes("sed -E 's/^\\$"), `${name} must not carry the hand-copied sed extraction`);
    assert.ok(!src.includes("\\{?[A-Za-z_][A-Za-z0-9_]*\\}?"), `${name} must not carry the hand-copied ref regex`);
  }
  const lib = readFileSync(LIB_VALUE, "utf8");
  assert.match(lib, /env_var_ref_name\(\)/, "the module must define env_var_ref_name");
});

test("installer ships envcheck.sh into provisioned repos (bin/lib) for the launcher", () => {
  const phase = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "slice", "afkslicelib", "shipgate.sh"), "utf8");
  assert.match(phase, /shipmanifest_ship "\$SCRIPT_DIR"/, "the lib must be installed next to the generated launchers (by the AFK phase, via the shipped-set module)");
});

test("launcherlib.sh sources the shipped lib and calls the module's checks in order (#126, #357)", () => {
  const lib = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "launcherlib.sh"), "utf8");
  assert.match(lib, /source bin\/lib\/envcheck\.sh/, "launcherlib.sh must source the shipped lib");
  let last = -1;
  for (const re of [
    /\[\[ ! -f "\$PROXY_STORE_DIR\/providers\.json" \]\]/,
    /node \.sandcastle\/proxylifecycle\/proxylifecycle\.mjs check/,
    /env_store_provider_key_names "\$PROXY_STORE_DIR\/providers\.json"/,
    /env_refuse_proxy_provider_env_entries "\$ENVF" "\$MODELS" \$PROVIDER_KEYS/,
    /env_assert_key_agreement "\$MODELS"/,
  ]) {
    const i = lib.search(re);
    assert.ok(i > last, `launcherlib.sh must call the module checks in order (missing: ${re})`);
    last = i;
  }
});

test("both launchers call the shared preflight with no arguments (#357)", () => {
  assert.match(readFileSync(AFK, "utf8"), /^launcher_preflight$/m, "bin/afk.sh must call the shared preflight with no arguments (#357: the store owns the names)");
  assert.match(readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "tui.sh"), "utf8"), /^launcher_preflight$/m, "bin/tui.sh must call the shared preflight with no arguments (#357: the store owns the names)");
});

test("launcherlib.sh carries none of the hand-copied credential blocks (#126, #357)", () => {
  const lib = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "launcherlib.sh"), "utf8");
  for (const gone of ["env_warn_perms", "EMPTY_KEYED", "DECLARED=", "BAD_BAKED", 'env_require_key "$ENVF" "$k"', "env_require_provider_keys", "GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY"]) {
    assert.ok(!lib.includes(gone), `launcherlib.sh must not carry ${gone} (#126, #357: the store's providers.json derives the names)`);
  }
  assert.ok(!lib.includes("env_secret_problem"), "no inline classification remains in the shared preflight");
  assert.ok(!lib.includes("placeholder $k in $ENVF"), "the old inline per-classification die messages must be gone");
  assert.ok(!lib.includes("!= PASTE_*"), "the old quote-blind placeholder check must be gone");
  assert.ok(!lib.includes('"$REF_NAME" == "GREENPT_API_KEY"'), "the hardcoded M9 re-check must be gone");
  assert.ok(!lib.includes('cmp -s - "$MODELS"'), "no baked-config byte-compare may remain (config is mounted, not baked)");
  assert.ok(!lib.includes("neither an env-var reference nor the keyless sentinel"), "the shape refusal must not be restated preflight-side (#126)");
  assert.ok(!lib.includes("providers.greenpt"), "no provider-name probe may remain in the shared preflight");
});

test("the shape refusal's wording lives only in the module (#126)", () => {
  assert.match(readFileSync(LIB_AGREE, "utf8"), /neither an env-var reference nor the keyless sentinel/, "the shape refusal's wording lives ONLY in the module (#126)");
});

test("live bin/afk.sh stays byte-identical to the rendered template (lockstep)", () => {
  const root = resolve(import.meta.dirname, "..", "..", "..");
  const modelsFiles = renderableModelsFiles(root);
  assert.ok(modelsFiles.length > 0, "no models.json to render from — the committed fixture must exist");
  const driver = [
    "set -euo pipefail",
    `cd ${JSON.stringify(root)}`,
    "source bin/lib/slice/render.sh",
    "source bin/lib/providerkeys.sh",
    `for m in ${modelsFiles.map((m) => JSON.stringify(m)).join(" ")}; do`,
    '  pk_parse "$m"',
    '  [[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "$m is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }',
    '  render_template bin/afk.sh.rendered bin/lib/slice/tpl/afk.sh.tpl',
    "  cmp bin/afk.sh.rendered bin/afk.sh",
    "  rm -f bin/afk.sh.rendered",
    '  printf \'LOCKSTEP-OK %s\\n\' "$m"',
    "done",
  ].join("\n");
  const r = spawnSync("bash", ["-c", driver, "lockstep"], { encoding: "utf8" });
  assert.equal(r.status, 0, `live launcher and rendered template diverged: ${r.stderr}`);
  for (const models of modelsFiles) {
    assert.ok(r.stdout.includes(`LOCKSTEP-OK ${models}\n`), `lockstep verdict missing for ${models}`);
  }
});
