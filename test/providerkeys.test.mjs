// Seam: the provider parse's single owner (issue #90). bin/lib/providerkeys.sh
// answers, for a models.json, in four buckets: which env-var names are
// required, which providers are keyless, which declare no credential at all,
// and which violate the rules. The installer's key gate, its .env/.env.example
// canonical template and both launcher renders draw their names from it —
// no hardcoded credential-name list remains at any consumer.
//
// The prefactor's contract (nothing new decided — copy-all is #91):
//   - the ref-SHAPE rule stays in bin/lib/envcheck.sh (env_var_ref_name);
//     this module classifies through it and never re-implements the shape;
//   - the one-supported-name rule (#39 M9: only ${GREENPT_API_KEY}) lives in
//     the owner as today's rule; a differently-named reference is a
//     violation, not a required name;
//   - violations are data: the owner never refuses — the installer renders
//     them with the exact refusals it has always used;
//   - a GreenPT-only repo parses to exactly [GREENPT_API_KEY] — the rendered
//     gate, template and launcher bytes are unchanged (byte-identity is
//     pinned by test/templategolden.test.mjs, test/envexample.test.mjs and
//     the lockstep test here + in test/keygate.test.mjs).
//
// Everything below runs offline: fixtures over the real module via bash, no
// docker, no installer execution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OWNER = resolve(ROOT, "bin", "lib", "providerkeys.sh");
const ENVCHECK = resolve(ROOT, "bin", "lib", "envcheck.sh");
const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");
const TPL_AFK = resolve(ROOT, "bin", "lib", "tpl", "afk.sh.tpl");
const TPL_TUI = resolve(ROOT, "bin", "lib", "tpl", "tui.sh.tpl");

// Run pk_parse over a fixture file through the real module; the harness
// flattens the multi-line buckets (records joined with '|') so the test can
// parse them from stdout.
function pk(fixture, ...args) {
  const dir = mkdtempSync(join(tmpdir(), "providerkeys-"));
  const file = join(dir, "models.json");
  if (fixture !== null) writeFileSync(file, typeof fixture === "string" ? fixture : JSON.stringify(fixture));
  try {
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'source "$LIB"\n' +
        'if pk_parse "$1" "${@:2}"; then st=ok; else st=$?; fi\n' +
        'flat() { printf "%s" "$1" | tr "\\n" "|" | sed -e "s/|$//"; }\n' +
        'printf "st=%s\\nrequired=%s\\nlist=%s\\nkeyless=%s\\nnocred=%s\\nviol=%s\\n" \\\n' +
        '  "$st" "$(flat "$PK_REQUIRED")" "$(flat "$PK_REQUIRED_LIST")" \\\n' +
        '  "$(flat "$PK_KEYLESS")" "$(flat "$PK_NO_CREDENTIAL")" "$(flat "$PK_VIOLATIONS")"\n',
        "pk", file, ...args,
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

// --- the buckets -------------------------------------------------------------

test("a GreenPT-style reference parses to exactly [GREENPT_API_KEY], no violations", () => {
  const r = pk(greenpt("${GREENPT_API_KEY}"), "greenpt");
  assert.equal(r.st, "ok");
  assert.equal(r.required, "GREENPT_API_KEY");
  assert.equal(r.list, "GREENPT_API_KEY");
  assert.equal(r.viol, "");
  assert.equal(r.keyless, "");
  assert.equal(r.nocred, "");
});

test("a bare $VAR reference is ref-shaped (envcheck parity) but violates the one-name rule (#39 M9)", () => {
  const r = pk(greenpt("$OTHER_KEY"), "greenpt");
  assert.equal(r.st, "ok");
  assert.equal(r.required, "");
  assert.equal(r.viol, "greenpt\tunsupported_name\tOTHER_KEY");
});

test("a literal key is a not_ref violation — never a bucket entry", () => {
  const r = pk(greenpt("sk-literal-123"), "greenpt");
  assert.equal(r.viol, "greenpt\tnot_ref");
  assert.equal(r.required, "");
});

test("an empty apiKey is a not_ref violation (today's rule — #91 softens it)", () => {
  const r = pk(greenpt(""), "greenpt");
  assert.equal(r.viol, "greenpt\tnot_ref");
});

test("an absent apiKey is a not_ref violation (today's rule — #91 softens it)", () => {
  const r = pk({ providers: { greenpt: { baseUrl: "https://example.invalid", models: [] } } }, "greenpt");
  assert.equal(r.viol, "greenpt\tnot_ref");
  assert.equal(r.keyless, "", "keyless stays empty until the sentinel decision (#91)");
});

test("a selected provider the file does not define is absent_provider", () => {
  const r = pk(greenpt("${GREENPT_API_KEY}"), "nope");
  assert.equal(r.viol, "nope\tabsent_provider");
  assert.equal(r.required, "");
});

test("no selection parses every provider in file order", () => {
  const r = pk({
    providers: {
      greenpt: { apiKey: "${GREENPT_API_KEY}" },
      splash: { apiKey: "no key required" },
      tensorx: { apiKey: "${TENSORX_API_KEY}" },
    },
  });
  assert.equal(r.st, "ok");
  assert.equal(r.required, "GREENPT_API_KEY");
  assert.equal(r.viol, "splash\tnot_ref|tensorx\tunsupported_name\tTENSORX_API_KEY");
});

test("providers sharing a reference dedupe to one required entry", () => {
  const r = pk({
    providers: {
      one: { apiKey: "${GREENPT_API_KEY}" },
      two: { apiKey: "$GREENPT_API_KEY" },
    },
  });
  assert.equal(r.required, "GREENPT_API_KEY");
  assert.equal(r.list, "GREENPT_API_KEY");
  assert.equal(r.viol, "");
});

test("selection subset: only selected providers contribute, deduped", () => {
  const r = pk(
    {
      providers: {
        a: { apiKey: "${GREENPT_API_KEY}" },
        b: { apiKey: "${GREENPT_API_KEY}" },
        c: { apiKey: "${GREENPT_API_KEY}" },
      },
    },
    "c", "a",
  );
  assert.equal(r.required, "GREENPT_API_KEY");
  assert.equal(r.list, "GREENPT_API_KEY");
  assert.equal(r.viol, "");
});

// --- structural failure surface ----------------------------------------------

test("invalid JSON: status 3, buckets reset, note on stderr", () => {
  const r = pk("not json", "greenpt");
  assert.equal(r.st, "3");
  assert.equal(r.required, "");
  assert.equal(r.viol, "");
  assert.match(r.stderr, /cannot parse/);
});

test("a missing file: status 3", () => {
  const r = pk(null, "greenpt");
  assert.equal(r.st, "3");
});

test("no providers object: status 3", () => {
  const r = pk({ models: [] }, "greenpt");
  assert.equal(r.st, "3");
  assert.match(r.stderr, /no providers object/);
});

// --- the shape rule keeps exactly one owner -----------------------------------

test("the owner classifies through envcheck.sh and never re-implements the ref shape", () => {
  const src = readFileSync(OWNER, "utf8");
  assert.match(src, /source "\$PROVIDERKEYS_DIR\/envcheck\.sh"/, "must reuse envcheck.sh");
  assert.match(src, /env_var_ref_name/, "classification must go through env_var_ref_name");
  assert.ok(!src.includes("^\\$\\{?"), "the ref regex must live only in envcheck.sh");
});

// --- the installer wiring (#90) ----------------------------------------------

test("the installer sources the owner and its gate iterates the derived names", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/providerkeys\.sh"$/m, "installer must source the parse owner");
  assert.match(src, /for REQ_KEY in \$\{PK_REQUIRED\}; do/, "the gate must iterate the parse-derived names");
  assert.match(src, /env_require_key "\$ENV_FILE" GH_TOKEN/, "GH_TOKEN stays an always-demanded separate check");
  assert.ok(
    !src.includes("for REQ_KEY in GREENPT"),
    "no hardcoded credential-name list may remain at the gate",
  );
});

test("the env template is assembled from the parse-derived names", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /canonical_env_template "\$PK_REQUIRED_LIST"/, "the writer consumes the owner's name list");
  assert.ok(!src.includes("ENV_TEMPLATE_EOF"), "the static heredoc must be gone");
});

test("both launcher renders receive the derived names (PROVIDER_KEY_NAMES)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const afk = src.match(/render_template bin\/afk\.sh[^;]*?;/s)?.[0] ?? "";
  const tui = src.match(/render_template bin\/tui\.sh[^;]*?;/s)?.[0] ?? "";
  assert.match(afk, /"PROVIDER_KEY_NAMES=\$PK_REQUIRED_LIST"/, "afk.sh render must bake the derived names");
  assert.match(tui, /"PROVIDER_KEY_NAMES=\$PK_REQUIRED_LIST"/, "tui.sh render must bake the derived names");
  for (const [name, tpl] of [["afk.sh.tpl", readFileSync(TPL_AFK, "utf8")], ["tui.sh.tpl", readFileSync(TPL_TUI, "utf8")]]) {
    assert.match(tpl, /for k in __PROVIDER_KEY_NAMES__ GH_TOKEN; do/, `${name} must take the names from the render value`);
    assert.ok(!tpl.includes("for k in GREENPT_API_KEY"), `${name} must not hardcode the credential-name list`);
  }
});

test("violations render with the exact refusals this gate has always used", () => {
  const src = readFileSync(INSTALLER, "utf8");
  // The two refusal texts, frozen byte-for-byte (wording predates #90):
  const notRef =
    "Your models.json $VK_PROV.apiKey is NOT an env-var reference (got: <redacted non-ref value>).\n" +
    "Refusing to continue: bake env-var references into images, never literal keys.\n" +
    'Fix ~/.pi/agent/models.json to \\"apiKey\\": \\"\\${GREENPT_API_KEY}\\" — the key value goes in .sandcastle/.env."';
  const unsupported =
    "Your models.json $VK_PROV.apiKey references \\${$VK_DETAIL} — only \\${GREENPT_API_KEY} is supported " +
    "(the .env template, the generated no-inheritance guards and both launchers are wired to that name).";
  assert.ok(src.includes(notRef), "the not_ref refusal must stay byte-identical");
  assert.ok(src.includes(unsupported), "the unsupported_name refusal must stay byte-identical");
  const block = src.slice(src.indexOf("if [[ -n \"$PK_VIOLATIONS\" ]]"), src.indexOf('done <<< "$PK_VIOLATIONS"'));
  assert.ok(!block.includes("$APIKEY_REF"), "the violation render never interpolates the declared value");
});

// --- the self-hosting chain ---------------------------------------------------

test("the owner over THIS repo's models.json renders the committed launchers byte-identically", () => {
  // The real chain, offline: pk_parse over .sandcastle/models.json (the
  // installer's own input here) → render both launcher templates with the
  // derived names → the committed bin/*.sh copies must match byte for byte.
  const r = spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail\n' +
      'cd "$1"\n' +
      'source bin/lib/render.sh\n' +
      'source bin/lib/providerkeys.sh\n' +
      'pk_parse .sandcastle/models.json greenpt\n' +
      '[[ -z "$PK_VIOLATIONS" && -n "$PK_REQUIRED_LIST" ]] || { echo "models.json of this repo is not provisionable: $PK_VIOLATIONS" >&2; exit 1; }\n' +
      'render_template bin/afk.sh.rendered bin/lib/tpl/afk.sh.tpl "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST"\n' +
      'render_template bin/tui.sh.rendered bin/lib/tpl/tui.sh.tpl "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST"\n' +
      'cmp bin/afk.sh.rendered bin/afk.sh && cmp bin/tui.sh.rendered bin/tui.sh\n' +
      'rm -f bin/afk.sh.rendered bin/tui.sh.rendered\n',
      "selfhost", ROOT,
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `self-host render diverged: ${r.stderr}`);
});
