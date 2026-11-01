// Seam: the installer's secret-literal gate (issue #40, M10) — extracted to
// bin/lib/secretgate.sh, sourced by bin/init-repo.sh, so it is exercisable
// offline: pure text files in a temp dir, no keys.
//
// Spec, independent of the implementation — spec §8: generated files
// (main.mts, both Dockerfiles, tui.mts) must contain no key material, and
// the gate fails closed (die → provisioning aborted):
//   - REAL key-shaped literals must still trip it (positive tests): OpenAI
//     sk- keys — legacy `sk-<alnum>` AND the modern `sk-proj-` /
//     `sk-svcacct-` shapes (GreenPT is OpenAI-compatible, so these are the
//     most likely real leaks) — GitHub `ghp_` / `github_pat_`, Slack
//     `xoxb/a/p-`, AWS `AKIA…`.
//   - PROSE must NOT trip it (negative tests): the old unanchored pattern
//     matched incidental substrings — any word ending in "sk-" followed by
//     8+ alphanumerics (e.g. `risk-12345678`) hard-failed provisioning with
//     "SECRET LITERAL detected". The prefix must carry a word-START
//     boundary, written as the portable `[[:<:]]` (GNU and BSD grep both
//     support it; `\b` is not portable to BSD).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "secretgate.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const SCAFFOLD = resolve(import.meta.dirname, "..", "bin", "lib", "interactiveslice.sh");
const LAUNCHERS = resolve(import.meta.dirname, "..", "bin", "lib", "launchers.sh");
const PHASE = resolve(import.meta.dirname, "..", "bin", "lib", "afkslice.sh");
const MODELS = resolve(import.meta.dirname, "..", "bin", "lib", "modelsfile.sh");
const GITLEAKS_CONFIG = resolve(import.meta.dirname, "..", ".gitleaks.toml");

function literalIn(content) {
  const dir = mkdirSync(join(tmpdir(), "secretgate-"), { recursive: true });
  const f = join(dir, "generated.mts");
  writeFileSync(f, content);
  try {
    return spawnSync("bash", ["-c", 'source "$LIB" && secret_literal_in "$1"', "x", f], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- negatives: prose must never trip the gate (M10 false positives) ----

test("negative: the reported fragment 'risk-12345678' does not trip the gate", () => {
  const r = literalIn("There is a risk-12345678 that this line fails.\n");
  assert.equal(r.status, 1, `gate tripped on prose: ${r.stderr}`);
});

test("negative: words ending in sk- followed by long alnum runs stay prose", () => {
  const r = literalIn("task-12345678 desk-12345678 whisk-12345678 risk-123456789012345678901234\n");
  assert.equal(r.status, 1, `gate tripped on prose: ${r.stderr}`);
});

test("negative: prefix glued inside a word run has no word-start boundary", () => {
  const r = literalIn("hash a1b2c3ghp_d4e5f6g7 is not a token\n");
  assert.equal(r.status, 1, `gate tripped on glued text: ${r.stderr}`);
});

test("negative: prefix without enough key material after it stays prose", () => {
  const r = literalIn("use ghp_ tokens and AKIA-style creds — never paste them\n");
  assert.equal(r.status, 1, `gate tripped on prose: ${r.stderr}`);
});

// --- positives: real key-shaped literals still trip the gate ------------

test("positive: legacy OpenAI shape sk-<alnum> trips the gate", () => {
  const r = literalIn('const k = "sk-abcdefgh1234";\n');
  assert.equal(r.status, 0, "gate must trip on sk-abcdefgh1234");
});

test("positive: modern OpenAI shape sk-proj-<alnum> trips the gate", () => {
  const r = literalIn('const k = "sk-proj-T3BlbkFJ123456";\n');
  assert.equal(r.status, 0, "gate must trip on sk-proj-T3BlbkFJ123456");
});

test("positive: modern OpenAI shape sk-svcacct-<alnum> trips the gate", () => {
  const r = literalIn('const k = "sk-svcacct-T3BlbkFJ123456";\n');
  assert.equal(r.status, 0, "gate must trip on sk-svcacct-T3BlbkFJ123456");
});

test("positive: GitHub ghp_ token trips the gate", () => {
  const r = literalIn('token: "ghp_0123456789abcdef"\n');
  assert.equal(r.status, 0, "gate must trip on ghp_0123456789abcdef");
});

test("positive: fine-grained GitHub github_pat_ token trips the gate", () => {
  const r = literalIn('token: "github_pat_ABCDEFGH_12345678"\n');
  assert.equal(r.status, 0, "gate must trip on github_pat_ABCDEFGH_12345678");
});

test("positive: Slack xoxb token trips the gate", () => {
  const r = literalIn('token: "xoxb-123456789-abc"\n');
  assert.equal(r.status, 0, "gate must trip on xoxb-123456789-abc");
});

test("positive: AWS AKIA access key id trips the gate", () => {
  const r = literalIn('aws_access_key_id = AKIAIOSFODNN7EXAMPLE\n');
  assert.equal(r.status, 0, "gate must trip on AKIAIOSFODNN7EXAMPLE");
});

test("positive: a missing file is not an error and does not trip the gate", () => {
  const r = spawnSync("bash", ["-c", 'source "$LIB" && secret_literal_in "/nonexistent/file.mts"', "x"], {
    encoding: "utf8",
    env: { ...process.env, LIB },
  });
  assert.equal(r.status, 1, "missing file must be skipped, not fatal");
});

// --- wiring: installer sources the lib, the gate stays fail-closed ------

test("installer sources the lib, drops the inline unanchored grep, keeps the die", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const lib = readFileSync(LIB, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/secretgate\.sh"$/m, "installer must source bin/lib/secretgate.sh");
  // #142: the wrapper is the LIB's — the phase modules call it and source the
  // lib themselves, so a definition here is exactly the back-edge that closed
  // the cycle afkslice → init-repo → launchers.
  assert.match(lib, /^secret_literal_gate\(\) \{$/m, "the gate wrapper must be defined by bin/lib/secretgate.sh (#142)");
  assert.ok(!/^secret_literal_gate\(\)/m.test(src), "the installer must NOT define the gate — its phases call it without the installer (#142)");
  assert.match(lib, /if secret_literal_in "\$f"; then/, "the gate wrapper must classify via the lib's own matcher");
  assert.ok(
    !src.includes("sk-[A-Za-z0-9]{8}|ghp_"),
    "the old inline unanchored grep pattern must be gone",
  );
  assert.match(lib, /SECRET LITERAL detected in \$f/, "the fail-closed die must remain");
});

// --- #142: the phase modules own the gate they call ----------------------
//
// bin/lib/afkslice.sh and bin/lib/launchers.sh call secret_literal_gate, and
// its only definition was in bin/init-repo.sh — the very file that sources
// them. The phase modules therefore held back-edges into their own caller
// (graphscan A1: the cycle afkslice → init-repo → launchers). The phase
// headers already pointed at secretgate.sh for the matchers (afkslice even
// listed the gate as coming from it); the definition is that file's business
// now, and this pins the seam BEHAVIOURALLY: sourcing a phase module ALONE —
// no installer, no shim-defined wrapper — must give the real, fail-closed
// gate over the files it is handed.
test("#142: a phase module provides the gate it calls, with no installer and no shim", () => {
  // Assembled at runtime, like the #119 fixture bite below: a committed line
  // carrying the dummy literal itself would trip the repo's own gate, and the
  // scoped .gitleaks.toml entry exempts only the exact dummy literal lines,
  // never an arbitrary line that contains one.
  const DUMMY = `ghp_${"0123456789abcdef"}`;
  const dir = mkdtempSync(join(tmpdir(), "secretgate-phase-"));
  try {
    const clean = join(dir, "clean.mts");
    const dirty = join(dir, "dirty.mts");
    writeFileSync(clean, 'const provenance = "https://example.invalid";\n');
    writeFileSync(dirty, `token: "${DUMMY}"\n`);
    for (const [name, module] of [["afkslice", PHASE], ["launchers", LAUNCHERS]]) {
      // Only the module is sourced. die/info/warn are the ambient host
      // helpers the installer provides at run time; the gate wrapper is NOT
      // stubbed here — the module has to bring it.
      const script = [
        "set -euo pipefail",
        'die() { printf "ERROR: %s\\n" "$*" >&2; exit 9; }',
        "info() { :; }",
        "warn() { :; }",
        `source ${JSON.stringify(module)}`,
        `declare -F secret_literal_gate >/dev/null || { printf "GATE NOT DEFINED by %s\\n" ${JSON.stringify(name)} >&2; exit 3; }`,
        `secret_literal_gate ${JSON.stringify(clean)}`,
        `secret_literal_gate ${JSON.stringify(dirty)}`,
      ].join("\n");
      const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
      assert.equal(r.status, 9, `${name}.sh must carry a fail-closed gate on its own (exit ${r.status}: ${r.stderr.trim()})`);
      assert.match(r.stderr, /SECRET LITERAL detected in .*dirty\.mts/, `${name}.sh: the die must name the offending file, not the clean one`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the gate pattern uses a portable word-start boundary (no GNU-only \\b, no BSD-only [[:<:]])", () => {
  const lib = readFileSync(LIB, "utf8");
  const grepLine = lib.split("\n").find((l) => l.trim().startsWith("grep -Eq"));
  assert.ok(grepLine, "the matcher must grep with the boundary pattern");
  assert.ok(grepLine.includes("(^|[^A-Za-z0-9_])"), "the pattern must anchor with plain POSIX ERE — portable across GNU and BSD grep");
  assert.ok(!grepLine.match(/\\bsk-/), "\\b is not portable to BSD grep");
  assert.ok(!grepLine.includes("[[:<:]]"), "[[:<:]] is BSD-only (GNU grep: Invalid character class name)");
});

test("the gate still scans both generated-file sets (AFK + interactive call sites)", () => {
  // #127: the AFK gate call site moved into the AFK phase module.
  // #129: the launcher renders moved to the launchers phase module, whose
  // gate covers BOTH generated launchers (bin/tui.sh joins — strict
  // coverage growth); the AFK gate drops the launcher file-arg.
  // #218: the shipped runtime modules join the AFK gate's file list (cheap
  // defense-in-depth over the shipped bytes).
  // #152 C4: the interactive gate call site moved into the interactive
  // build phase module.
  const phase = readFileSync(PHASE, "utf8");
  const launchers = readFileSync(LAUNCHERS, "utf8");
  const ibuild = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "interactivebuild.sh"), "utf8");
  assert.match(phase, /secret_literal_gate "\$AFK_DF" "\$AFK_MAIN" \.sandcastle\/afklock\.mjs \.sandcastle\/afksync\.mjs \.sandcastle\/afkqueue\.mjs \.sandcastle\/prompt\.md/, "AFK slice gate call site must remain, covering the shipped modules (#218)");
  assert.match(launchers, /secret_literal_gate bin\/afk\.sh bin\/tui\.sh/, "the launchers phase must gate both generated launchers");
  assert.match(ibuild, /secret_literal_gate "\$DF" \.sandcastle\/tui\.mts/, "interactive slice gate call site must remain (now in the interactive build phase module)");
});

// --- json_apikey_literal_in (#62): the JSON apiKey-value matcher ---------
//
// Second shape, second matcher (#62): models.json and advisor.json used to
// be checked with an inline grep conflating two shapes — a bare unanchored
// `sk-[A-Za-z0-9]` (the M10 false-positive machine) and `"apiKey": "<not
// starting with $>"`. The JSON shape now has its own matcher; the call sites
// compose it with the word-bounded token matcher above. Policy stays at the
// call sites (models: die, advisor: warn); the matchers carry only shapes.

function jsonLiteralIn(content) {
  const dir = mkdirSync(join(tmpdir(), "secretgate-json-"), { recursive: true });
  const f = join(dir, "config.json");
  writeFileSync(f, content);
  try {
    return spawnSync("bash", ["-c", 'source "$LIB" && json_apikey_literal_in "$1"', "x", f], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("json: a pasted literal apiKey trips the matcher", () => {
  const r = jsonLiteralIn('{"providers":{"greenpt":{"apiKey":"sk-realkey12345678","models":[]}}}');
  assert.equal(r.status, 0, "a literal apiKey value must trip the matcher");
});

test("json: an env-var reference is the convention and stays clean", () => {
  const r = jsonLiteralIn('{"providers":{"greenpt":{"apiKey":"${GREENPT_API_KEY}","models":[]}}}');
  assert.equal(r.status, 1, "an env-var reference must NOT trip the matcher");
});

test("json: api_key / API_KEY spellings are covered", () => {
  for (const spelling of ["api_key", "API_KEY"]) {
    const r = jsonLiteralIn(`{"${spelling}":"pasted-literal-value"}`);
    assert.equal(r.status, 0, `${spelling} must trip the matcher`);
  }
});

test("json: whitespace variants between colon and value are covered", () => {
  const r = jsonLiteralIn('{"apiKey" :   "pasted-literal-value"}');
  assert.equal(r.status, 0, "padded JSON must trip the matcher");
});

test("json: an empty value is not an env reference and trips too", () => {
  const r = jsonLiteralIn('{"apiKey":""}');
  assert.equal(r.status, 0, "a literal empty string is not an env reference — flagged like any literal");
});

test("json: a missing file is not an error and does not trip", () => {
  const r = spawnSync("bash", ["-c", 'source "$LIB" && json_apikey_literal_in "/nonexistent/config.json"', "x"], {
    encoding: "utf8",
    env: { ...process.env, LIB },
  });
  assert.equal(r.status, 1, "missing file must be skipped, not fatal");
});

test("json: the bare unanchored sk- fragment that made M10 dangerous is gone from the installer", () => {
  // #130: the models-file gate moved into the modelsfile phase module — the
  // pins follow it.
  const src = readFileSync(MODELS, "utf8");
  assert.ok(!src.includes("sk-[A-Za-z0-9]|api"), "the old conflated inline grep must be gone from the phase module");
  assert.ok(!readFileSync(INSTALLER, "utf8").includes("sk-[A-Za-z0-9]|api"), "the old conflated inline grep must stay gone from the installer");
  // The models gate must NOT compose the JSON apiKey matcher: its "[^"]-not-$
  // shape cannot know the keyless sentinel ("no key required") is legitimate,
  // and it refused every copy-all run with a keyless provider (#95). Spec
  // §4.2: models.json dies STRUCTURALLY (pk_parse re-run on the copy, the
  // parse owner); the matcher survives only for advisor.json (no sentinel
  // vocabulary there). Key SHAPES anywhere in the copy stay with
  // secret_literal_in.
  assert.ok(!src.includes('json_apikey_literal_in "$MODELS_FILE.new"'), "the models gate must not compose the JSON apiKey matcher (sentinel false positive, #95)");
  assert.match(src, /secret_literal_in "\$MODELS_FILE\.new"/, "the models copy must still be scanned for key SHAPES (whole file, any field)");
  assert.match(src, /pk_parse "\$MODELS_FILE\.new" >\/dev\/null 2>&1 \|\| echo "__pk_parse_failed__"/, "the models copy must pass the parse owner's sentinel-aware verdict (#95)");
  // #128: the advisor gate moved into the interactive-scaffold phase module.
  assert.match(readFileSync(SCAFFOLD, "utf8"), /secret_literal_in "\$ADV_STAGED" \|\| json_apikey_literal_in "\$ADV_STAGED"/, "advisor.json must compose both matchers (now in the scaffold phase module)");
});

test("context-file check migrates onto the word-bounded token matcher (#62)", () => {
  // #128: the copy loop moved into the interactive-scaffold phase module; the
  // warn policy stays at the (moved) call site.
  const src = readFileSync(INSTALLER, "utf8");
  const scaffold = readFileSync(SCAFFOLD, "utf8");
  assert.ok(!src.includes("grep -Eq 'sk-[A-Za-z0-9]{20}'") && !scaffold.includes("grep -Eq 'sk-[A-Za-z0-9]{20}'"), "the old unanchored sk-{20} context-file grep must be gone");
  assert.match(scaffold, /if secret_literal_in "\$PI_CFG_DIR\/\$item"; then/, "context files must classify via the token matcher (warn policy stays at the call site)");
});

test("migration semantics: the old sk-{20} false positive is now prose; real token shapes are caught", () => {
  // Old behavior: unanchored sk-[A-Za-z0-9]{20} tripped on "risk-" + 20 alnum.
  const prose = literalIn("the risk-abcdefghijklmnopqrstu in this doc is not a key\n");
  assert.equal(prose.status, 1, "the word boundary must keep prose prose");
  // New coverage: any provider's word-bounded shape now warns in context files.
  const ghp = literalIn("see ghp_1234567890abcdef in the docs\n");
  assert.equal(ghp.status, 0, "a word-bounded ghp_ token must be caught (broader than the old sk-only check)");
});

// --- #119: the fixture-file allowlist is scoped to the dummy literals ----
//
// The gitleaks allowlist for this file was path-only: the whole file exempt
// forever, so any secret-shaped string pasted into it while debugging a gate
// failure would be silently auto-allowed by the hooks AND by CI. The scoped
// entry tolerates exactly the dummy token literals the fixtures contain
// (sibling pattern: path + regexes + condition = "AND") — anything else in
// the file is flagged.
test("#119: the fixture-file allowlist tolerates only the dummy token literals", (t) => {
  const GITLEAKS = process.env.GITLEAKS_BIN ||
    ["/usr/local/bin/gitleaks", "/usr/bin/gitleaks", join(process.env.HOME ?? "", ".local/bin/gitleaks")]
      .find((p) => p && existsSync(p));
  if (!GITLEAKS) {
    t.skip("gitleaks not installed — the secret-scan CI workflow runs this check for real");
    return;
  }
  // Git mode, mirroring the gate that actually runs: the hook scans staged
  // content (`gitleaks git --pre-commit --staged`) and CI scans full history
  // (`gitleaks git .`). (Allowlist semantics differ in --no-git mode; the
  // committed gate is git-mode, so that is what this test exercises.)
  const dir = mkdtempSync(join(tmpdir(), "gitleaks-scope-"));
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, ".gitleaks.toml"), readFileSync(GITLEAKS_CONFIG));
  const fixtureCopy = join(dir, "test", "secretgate.test.mjs");
  writeFileSync(fixtureCopy, readFileSync(import.meta.filename));
  const git = (...args) => spawnSync("git", args, { encoding: "utf8", cwd: dir });
  const scan = (...args) => spawnSync(GITLEAKS, ["git", ...args], { encoding: "utf8", cwd: dir });
  try {
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("-c", "user.email=scope-test@local", "-c", "user.name=scope-test", "commit", "-qm", "pristine fixtures");
    // the committed fixtures: only dummy literals → clean under the scoped
    // allowlist (no false positives)
    assert.equal(scan("--redact", "--verbose", ".").status, 0,
      "the committed fixtures must scan clean under the scoped allowlist");
    // a REAL-shaped secret in the same file, outside the dummy literals:
    // must still be flagged — never auto-allowed by the fixture exemption.
    // Assembled at runtime so THIS committed source carries no literal that
    // would itself trip the gate (the scoped allowlist must not need to
    // exempt the test's own bite string).
    // The bite extends the ghp_ dummy with three extra characters — the
    // same token shape the gate trips on, but NOT the exact dummy the
    // allowlist exempts (regexes are anchored ^…$): a longer token cannot
    // ride the dummy's exemption.
    const bite = 'token: "ghp_0123456789abcdef' + 'XYZ"';
    writeFileSync(fixtureCopy, readFileSync(fixtureCopy) + bite + "\n");
    git("add", "test/secretgate.test.mjs");
    assert.equal(scan("--pre-commit", "--staged", "--redact").status, 1,
      "a secret-shaped string outside the dummy literals must be flagged, not auto-allowed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
