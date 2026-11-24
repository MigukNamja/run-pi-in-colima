import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const OWNER = resolve(ROOT, "bin", "lib", "providerkeys.sh");
const ENVCHECK = resolve(ROOT, "bin", "lib", "envcheck.sh");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
const LAUNCHERS = resolve(ROOT, "bin", "lib", "launchers.sh");
const KEYGATE = resolve(ROOT, "bin", "lib", "keygate.sh");
const MODELS = resolve(ROOT, "bin", "lib", "modelsfile.sh");
const TPL_AFK = resolve(ROOT, "bin", "lib", "slice", "tpl", "afk.sh.tpl");
const TPL_TUI = resolve(ROOT, "bin", "lib", "slice", "tpl", "tui.sh.tpl");
const SECRETS = resolve(ROOT, "bin", "lib", "secretgate.sh");

function pk(cmd, fixture, ...args) {
  const dir = mkdtempSync(join(tmpdir(), "providerkeys-"));
  const file = join(dir, "models.json");
  const outFile = join(dir, "translated.json");
  if (fixture !== null) writeFileSync(file, typeof fixture === "string" ? fixture : JSON.stringify(fixture));
  try {
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'source "$LIB"\n' +
        'file="$1"; out="$2"; shift 2\n' +
        'if [ "$CMD" = pk_translate ]; then\n' +
        '  if pk_translate "$file" "$out"; then st=ok; else st=$?; fi\n' +
        'else\n' +
        '  if pk_parse "$file" "$@"; then st=ok; else st=$?; fi\n' +
        'fi\n' +
        'flat() { printf "%s" "$1" | tr "\\n" "|" | sed -e "s/|$//"; }\n' +
        'printf "st=%s\\nrequired=%s\\nlist=%s\\nkeyless=%s\\nnocred=%s\\nviol=%s\\ntr=%s\\nll=%s\\n" \\\n' +
        '  "$st" "$(flat "$PK_REQUIRED")" "$(flat "$PK_REQUIRED_LIST")" \\\n' +
        '  "$(flat "$PK_KEYLESS")" "$(flat "$PK_NO_CREDENTIAL")" "$(flat "$PK_VIOLATIONS")" \\\n' +
        '  "$(flat "$PK_TRANSLATED")" "$(flat "$PK_LINKLOCAL")"\n',
        "pk", file, outFile, ...args,
      ],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER, CMD: cmd } },
    );
    assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
    const out = {};
    for (const line of r.stdout.trim().split("\n")) {
      const i = line.indexOf("=");
      out[line.slice(0, i)] = line.slice(i + 1);
    }
    out.stderr = r.stderr;
    out.dir = dir;
    out.file = file;
    out.outFile = outFile;
    out.translatedJson = existsSync(outFile) ? readFileSync(outFile, "utf8") : null;
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const parse = (fixture, ...args) => pk("pk_parse", fixture, ...args);
const translate = (fixture) => pk("pk_translate", fixture);
function mref(fixture, model) {
  const dir = mkdtempSync(join(tmpdir(), "providerkeys-mref-"));
  const file = join(dir, "models.json");
  if (fixture !== null) writeFileSync(file, typeof fixture === "string" ? fixture : JSON.stringify(fixture));
  try {
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'source "$LIB"\n' +
        'file="$1"; model="$2"\n' +
        'if pk_model_ref "$file" "$model"; then st=ok; else st=$?; fi\n' +
        'printf "st=%s\nref=%s\nerr=%s\n" "$st" "${PK_MODEL_REF-}" "${PK_MODEL_ERR-}"\n',
        "mref", file, model,
      ],
      { encoding: "utf8", env: { ...process.env, LIB: OWNER } },
    );
    assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
    const out = {};
    for (const line of r.stdout.trim().split("\n")) {
      const i = line.indexOf("=");
      out[line.slice(0, i)] = line.slice(i + 1);
    }
    out.stderr = r.stderr;
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const greenpt = (apiKey) => ({ providers: { greenpt: { baseUrl: "https://example.invalid", apiKey, models: [] } } });


test("a canonical reference parses to exactly [GREENPT_API_KEY], no violations", () => {
  const r = parse(greenpt("${GREENPT_API_KEY}"), "greenpt");
  assert.equal(r.st, "ok");
  assert.equal(r.required, "GREENPT_API_KEY");
  assert.equal(r.list, "GREENPT_API_KEY");
  assert.equal(r.viol, "");
  assert.equal(r.keyless, "");
  assert.equal(r.nocred, "");
});

test("the family ignores case, '_' and '-': REDPT_API_KEY == RedPT for provider RedPT", () => {
  const r = parse({ providers: { RedPT: { apiKey: "${redpt_api_KEY}" } } });
  assert.equal(r.required, "redpt_api_KEY", "the DECLARED spelling is what .env and guards use");
  assert.equal(r.viol, "");
});

test("a bare $VAR reference is ref-shaped (envcheck parity) and canonical", () => {
  const r = parse(greenpt("$GREENPT_API_KEY"));
  assert.equal(r.required, "GREENPT_API_KEY");
  assert.equal(r.viol, "");
});

test("a reference outside the derived family is noncanonical_name (loud, fix the file)", () => {
  const r = parse(greenpt("${MY_GREENPT_KEY}"));
  assert.equal(r.st, "ok");
  assert.equal(r.required, "");
  assert.equal(r.viol, "greenpt\tnoncanonical_name\tMY_GREENPT_KEY");
});

test("a provider keyed with GH_TOKEN is refused (the AFK slice's token, never a provider key)", () => {
  const r = parse(greenpt("${GH_TOKEN}"));
  assert.equal(r.viol, "greenpt\tgh_token_key\tGH_TOKEN");
  assert.equal(r.required, "");
});

test("a literal key is a not_ref violation — never a bucket entry", () => {
  const r = parse(greenpt("sk-literal-123"));
  assert.equal(r.viol, "greenpt\tnot_ref");
  assert.equal(r.required, "");
});

test("an empty apiKey is empty_credential (pi rejects the whole file)", () => {
  const r = parse(greenpt(""));
  assert.equal(r.viol, "greenpt\tempty_credential");
});

test("a !command credential is command_credential", () => {
  const r = parse(greenpt("!op read 'GreenPT'"));
  assert.equal(r.viol, "greenpt\tcommand_credential");
});

test("pi's ollama dummy is blessed_literal", () => {
  const r = parse(greenpt("ollama"));
  assert.equal(r.viol, "greenpt\tblessed_literal\tollama");
});

test("an absent apiKey is soft: PK_NO_CREDENTIAL, no violation (#91)", () => {
  const r = parse({ providers: { greenpt: { baseUrl: "https://example.invalid", models: [] } } });
  assert.equal(r.st, "ok");
  assert.equal(r.viol, "");
  assert.equal(r.nocred, "greenpt");
  assert.equal(r.required, "");
  assert.equal(r.keyless, "");
});

test("the keyless sentinel goes to PK_KEYLESS and contributes nothing (#91)", () => {
  const r = parse({ providers: { splash: { baseUrl: "http://127.0.0.1:8001/v1", apiKey: "no key required" } } });
  assert.equal(r.st, "ok");
  assert.equal(r.viol, "");
  assert.equal(r.keyless, "splash");
  assert.equal(r.required, "");
});

test("two providers deriving the same name collide: duplicate_name (#91 injectivity)", () => {
  const r = parse({
    providers: {
      one: { apiKey: "${ONE_API_KEY}" },
      One: { apiKey: "${ONE_API_KEY}" },
    },
  });
  assert.equal(r.required, "ONE_API_KEY");
  assert.equal(r.viol, "One\tduplicate_name\tONE_API_KEY\tone");
});

test("#116: the duplicate_name record's owner is the FIRST provider, separator-blind", () => {
  const r = parse({
    providers: {
      "green-pt": { apiKey: "${GREENPT_API_KEY}" },
      GreenPT: { apiKey: "${GREENPT_API_KEY}" },
    },
  });
  assert.equal(r.viol, "GreenPT\tduplicate_name\tGREENPT_API_KEY\tgreen-pt");
});

test("a selected provider the file does not define is absent_provider", () => {
  const r = parse(greenpt("${GREENPT_API_KEY}"), "nope");
  assert.equal(r.viol, "nope\tabsent_provider");
  assert.equal(r.required, "");
});

test("no selection parses EVERY provider — copy-all, file order (#91)", () => {
  const r = parse({
    providers: {
      greenpt: { apiKey: "${GREENPT_API_KEY}" },
      splash: { apiKey: "no key required" },
      tensorx: { apiKey: "${TENSORX_API_KEY}" },
      nokey: { baseUrl: "https://x.example" },
    },
  });
  assert.equal(r.st, "ok");
  assert.equal(r.required, "GREENPT_API_KEY|TENSORX_API_KEY");
  assert.equal(r.list, "GREENPT_API_KEY TENSORX_API_KEY");
  assert.equal(r.keyless, "splash");
  assert.equal(r.nocred, "nokey");
  assert.equal(r.viol, "");
});

test("selection subset: only selected providers contribute", () => {
  const r = parse(
    {
      providers: {
        a: { apiKey: "${A_API_KEY}" },
        b: { apiKey: "${B_API_KEY}" },
      },
    },
    "b",
  );
  assert.equal(r.required, "B_API_KEY");
  assert.equal(r.list, "B_API_KEY");
  assert.equal(r.viol, "");
});


const MREF_SET = {
  providers: {
    greenpt: {
      baseUrl: "https://example.invalid",
      apiKey: "${GREENPT_API_KEY}",
      models: [{ id: "glm-5.3-flash" }, { id: "deepseek-v4.1-flash" }],
    },
    tensorx: {
      baseUrl: "https://example.invalid",
      apiKey: "${TENSORX_API_KEY}",
      models: [{ id: "deepseek/deepseek-v4.1-flash-1017" }, { id: "unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M" }, { id: "agent@v2" }],
    },
  },
};

test("a qualified in-set reference resolves to itself, unchanged", () => {
  const r = mref(MREF_SET, "greenpt/glm-5.3-flash");
  assert.equal(r.st, "ok");
  assert.equal(r.ref, "greenpt/glm-5.3-flash");
});

test("a bare id resolves when exactly one copied provider declares it", () => {
  const r = mref(MREF_SET, "glm-5.3-flash");
  assert.equal(r.st, "ok");
  assert.equal(r.ref, "greenpt/glm-5.3-flash");
  const amb = mref({
    providers: {
      a: { apiKey: "${A_API_KEY}", models: [{ id: "dup" }] },
      b: { apiKey: "${B_API_KEY}", models: [{ id: "dup" }] },
    },
  }, "dup");
  assert.equal(amb.st, "1");
  assert.match(amb.err, /more than one copied provider \(a b\) — qualify the reference as provider\/id/);
});

test("an out-of-set reference is refused, naming the copied providers and ids", () => {
  const r = mref(MREF_SET, "glm-9-unicorn");
  assert.equal(r.st, "1");
  assert.equal(r.ref, "");
  assert.match(r.err, /'glm-9-unicorn' is not a copied model id — copied providers and ids: greenpt: glm-5\.3-flash, deepseek-v4\.1-flash; tensorx: /);
  const q = mref(MREF_SET, "greenpt/nope");
  assert.equal(q.st, "1");
  assert.match(q.err, /provider 'greenpt' has no copied model id 'nope' — copied ids for 'greenpt': glm-5\.3-flash, deepseek-v4\.1-flash/);
});

test("the default name is validated, not trusted: a set lacking it must pass --model", () => {
  const r = mref({ providers: { only: { apiKey: "${ONLY_API_KEY}", models: [{ id: "other-id" }] } } }, "glm-5.3-flash");
  assert.equal(r.st, "1");
  assert.match(r.err, /'glm-5\.3-flash' is not a copied model id/);
});

test("a level-shaped tail is refused with the --thinking remedy (the stem exists)", () => {
  const q = mref(MREF_SET, "greenpt/glm-5.3-flash:high");
  assert.equal(q.st, "1");
  assert.match(q.err, /ends in ':high' — a thinking level never comes from the model id; pass --thinking high \(the copied id 'glm-5\.3-flash' exists under provider 'greenpt'\)/);
  const b = mref(MREF_SET, "glm-5.3-flash:xhigh");
  assert.equal(b.st, "1");
  assert.match(b.err, /ends in ':xhigh' — a thinking level never comes from the model id/);
  const amb = mref({
    providers: {
      a: { apiKey: "${A_API_KEY}", models: [{ id: "m" }] },
      b: { apiKey: "${B_API_KEY}", models: [{ id: "m" }] },
    },
  }, "m:low");
  assert.equal(amb.st, "1");
  assert.match(amb.err, /pass --thinking low and qualify the id as provider\/id/);
});

test("':' and '@' survive end-to-end; a slash-bearing id splits only where a real provider name matches", () => {
  for (const [model, ref] of [
    ["tensorx/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M", "tensorx/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M"],
    ["tensorx/agent@v2", "tensorx/agent@v2"],
    ["deepseek/deepseek-v4.1-flash-1017", "tensorx/deepseek/deepseek-v4.1-flash-1017"],
  ]) {
    const r = mref(MREF_SET, model);
    assert.equal(r.st, "ok", `${model}: ${r.err}`);
    assert.equal(r.ref, ref, `${model} -> ${r.ref}`);
  }
});

test("references outside the character set are refused; so is a slash-bearing provider name", () => {
  const bad = mref(MREF_SET, "bad ref");
  assert.equal(bad.st, "1");
  assert.match(bad.err, /is not in the model-reference character set/);
  const slash = mref({ providers: { "a/b": { apiKey: "${AB_API_KEY}", models: [{ id: "m1" }] } } }, "a/b/m1");
  assert.equal(slash.st, "1");
  assert.match(slash.err, /provider name 'a\/b' contains '\/' or is outside the provider-name character set/);
  const pv = parse({ providers: { "a/b": { apiKey: "${AB_API_KEY}" } } });
  assert.match(pv.viol, /a\/b\tprovider_name\ta\/b/);
  const mv = parse({ providers: { ok: { apiKey: "${OK_API_KEY}", models: [{ id: "bad id with space" }] } } });
  assert.match(mv.viol, /ok\tmodel_id\tbad id with space/);
});

test("pk_model_ref: missing file or empty model is refused with a data/naming error", () => {
  const nofile = mref(null, "x");
  assert.equal(nofile.st, "3");
  const empty = mref(MREF_SET, "");
  assert.equal(empty.st, "1");
  assert.match(empty.err, /the model reference is empty/);
});

test("pk_model_ref: unparseable JSON and a providers-less document are data errors (status 3)", () => {
  const bad = mref("this is { not json", "x");
  assert.equal(bad.st, "3");
  assert.equal(bad.ref, "");
  assert.match(bad.stderr, /pk_model_index: cannot parse .* as JSON/);
  const noprov = mref({ models: [] }, "x");
  assert.equal(noprov.st, "3");
  assert.match(noprov.stderr, /pk_model_index: no providers object in/);
});

test("a qualified :level tail whose stem does not exist falls to the no-such-id refusal, naming the full tailed id", () => {
  const r = mref(MREF_SET, "greenpt/nope:high");
  assert.equal(r.st, "1");
  assert.equal(r.ref, "");
  assert.match(r.err, /provider 'greenpt' has no copied model id 'nope:high' — copied ids for 'greenpt': glm-5\.3-flash, deepseek-v4\.1-flash/);
});


test("loopback hosts are translated, host component only (scheme/port/path preserved)", () => {
  const r = translate({
    providers: {
      a: { baseUrl: "http://localhost:1234/v1" },
      b: { baseUrl: "http://127.0.0.1:8001/v1" },
      c: { baseUrl: "http://0.0.0.0:5678" },
      d: { baseUrl: "http://[::1]:9/v2" },
      e: { baseUrl: "https://keep.example.com:8443/path?q=1" },
    },
  });
  assert.equal(r.st, "ok");
  assert.equal(r.tr, "a|b|c|d");
  const doc = JSON.parse(r.translatedJson);
  assert.equal(doc.providers.a.baseUrl, "http://host.docker.internal:1234/v1");
  assert.equal(doc.providers.b.baseUrl, "http://host.docker.internal:8001/v1");
  assert.equal(doc.providers.c.baseUrl, "http://host.docker.internal:5678");
  assert.equal(doc.providers.d.baseUrl, "http://host.docker.internal:9/v2");
  assert.equal(doc.providers.e.baseUrl, "https://keep.example.com:8443/path?q=1", "non-loopback passes verbatim");
});

test("link-local addresses cannot be translated: classified, warn-and-continue", () => {
  const r = translate({ providers: { ll: { baseUrl: "http://169.254.1.5:8080/v1" } } });
  assert.equal(r.st, "ok");
  assert.equal(r.tr, "");
  assert.equal(r.ll, "ll\t169.254.1.5:8080", "the record carries the provider and the host:port for the warn line");
  const doc = JSON.parse(r.translatedJson);
  assert.match(doc.providers.ll.baseUrl, /^http:\/\/169\.254\./, "link-local stays verbatim");
});

test("invalid input to pk_translate: status 3", () => {
  const r = translate("not json");
  assert.equal(r.st, "3");
});


test("invalid JSON: status 3, buckets reset, note on stderr", () => {
  const r = parse("not json", "greenpt");
  assert.equal(r.st, "3");
  assert.equal(r.required, "");
  assert.equal(r.viol, "");
  assert.match(r.stderr, /cannot parse/);
});

test("a missing file: status 3", () => {
  const r = parse(null, "greenpt");
  assert.equal(r.st, "3");
});

test("no providers object: status 3", () => {
  const r = parse({ models: [] }, "greenpt");
  assert.equal(r.st, "3");
  assert.match(r.stderr, /no providers object/);
});


test("the owner classifies through envcheck.sh and never re-implements the ref shape", () => {
  const src = readFileSync(OWNER, "utf8");
  assert.match(src, /source "\$PROVIDERKEYS_DIR\/envcheck\.sh"/, "must reuse envcheck.sh");
  assert.match(readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "providerkeyslib", "pkparse.sh"), "utf8"), /env_var_ref_name/, "classification must go through env_var_ref_name");
  assert.ok(!src.includes("^\\$\\{?"), "the ref regex must live only in envcheck.sh");
  assert.match(readFileSync(ENVCHECK, "utf8"), /^ENV_KEYLESS_SENTINEL="no key required"$/m, "the sentinel constant lives in the module (#126)");
  assert.match(src, /^PK_KEYLESS_SENTINEL="\$ENV_KEYLESS_SENTINEL"$/m, "the owner sources it under its PK_ alias (#126)");
  assert.ok(!/^PK_KEYLESS_SENTINEL="no key required"/m.test(src), "the owner must not re-assign the literal");
});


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
  assert.ok(!existsSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "envexample.sh")), "#357: envexample.sh is deleted from the shipped lib");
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
  const lib = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "launcherlib.sh"), "utf8");
  assert.match(lib, /env_store_provider_key_names "\$PROXY_STORE_DIR\/providers\.json"/, "launcherlib.sh derives the sweep names from the store (#357)");
});

const pkRefusal = (fixtureJson, ...scope) => {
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
  const absent = pkRefusal(GREENPT_TENSORX, "ghost");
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

test("the translated-provider note names both host-service requirements; link-local warns", () => {
  const src = readFileSync(MODELS, "utf8");
  assert.match(src, /loopback address translated to host\.docker\.internal/, "translation is reported");
  assert.match(src, /\(1\) bind where the container can reach it and \(2\) accept host\.docker\.internal/, "one note line, both requirements");
  assert.match(src, /link-local address .* cannot be translated/, "link-local warns and continues");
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
      'source bin/lib/sentences.sh\n' +
      'source bin/lib/providerkeys.sh\n' +
      'pk_parse "$FIX"\n' +
      '[[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "fixture models.json is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }\n' +
      'render_template "$SCRATCH/afk.sh.rendered" bin/lib/slice/tpl/afk.sh.tpl "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" "${SENTENCE_ARGS[@]}"\n' +
      'render_template "$SCRATCH/tui.sh.rendered" bin/lib/slice/tpl/tui.sh.tpl "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" "${SENTENCE_ARGS[@]}"\n' +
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

test("pk_translate produces the copy-all shape (translated, sentinel verbatim) on a synthetic host set", () => {
  const host = {
    providers: {
      greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [{ id: "glm-5.3-flash" }] },
      splash: { baseUrl: "http://127.0.0.1:8001/v1", apiKey: "no key required", models: [{ id: "splash-mini" }] },
      tensorx: { baseUrl: "https://api.tensorx.invalid/v1", apiKey: "${TENSORX_API_KEY}", models: [{ id: "tensorx-1" }] },
    },
  };
  const r = translate(host);
  assert.equal(r.st, "ok", `pk_translate failed: ${r.stderr}`);
  const m = JSON.parse(r.translatedJson);
  const names = Object.keys(m.providers);
  assert.ok(names.includes("greenpt") && names.includes("splash") && names.includes("tensorx"), "all three providers copied");
  assert.equal(m.providers.splash.apiKey, "no key required", "the sentinel is copied verbatim");
  assert.equal(m.providers.splash.baseUrl, "http://host.docker.internal:8001/v1", "loopback translated, port/path preserved");
  assert.equal(m.providers.greenpt.baseUrl, "https://api.eu.greenpt.ai/v1", "remote hosts untouched");
  assert.equal(m.providers.greenpt.apiKey, "${GREENPT_API_KEY}", "references copied verbatim");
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

test("the copy gate passes the keyless sentinel and refuses a generic literal by the parse owner (#95)", () => {
  const dir = mkdtempSync(join(tmpdir(), "copygate-"));
  try {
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

    for (const key of ["sk-proj-4fY9xQ2mLp8TnRvKwZ3aBcDd", "ghp_16CharactersXx", "github_pat_11ABCDEFG0aA", "xoxb-123456789012", "AKIAIOSFODNN7EXAMPLE"]) {
      const shaped = run("shaped.json", { providers: { ...providers, tensorx: { ...providers.tensorx, apiKey: key } } });
      assert.match(shaped.stdout, /^REFUSE/, `a realistic literal key (${key.slice(0, 10)}…) must be refused by the gate`);
    }

    const dollar = run("dollar.json", { providers: { ...providers, tensorx: { ...providers.tensorx, apiKey: "$1x not a ref" } } });
    assert.match(dollar.stdout, /^REFUSE/, "a $-prefixed non-reference must be refused (the old matcher was blind to it)");

    const broken = run("broken.json", "this is not json\n", true);
    assert.equal(broken.status, 0, "the marker path must complete, not abort the run");
    assert.match(broken.stdout, /^REFUSE/, "an unparseable copy must refuse (fail closed)");
    assert.match(broken.stdout, /__pk_parse_failed__/, "the parse-failure marker fires");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
