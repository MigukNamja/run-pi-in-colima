// Seam: the .env key gate (issue #39, M8 + M9) — extracted to
// bin/lib/envcheck.sh, sourced by bin/init-repo.sh (installer gate) and
// shipped to provisioned repos for bin/afk.sh (AFK launcher preflight), so
// it is exercisable offline: pure text files in a temp dir, no keys.
//
// Spec, independent of the implementation:
//   M8 — placeholder detection must apply AFTER quote stripping and
//   whitespace trimming. `KEY="PASTE_…"` used to pass (value starts with a
//   quote), the quote was stripped downstream, and the placeholder reached
//   the API as a literal key — the exact failure the key-posture ADR
//   exists to prevent. Same for single quotes, outer padding, quoted-empty
//   and whitespace-only values: all must be rejected at the gate, not
//   deferred to request time. Values are never echoed — only the key NAME.
//   M9 — the installer accepts any env-var reference in models.json's
//   greenpt.apiKey but the whole system (template, no-inheritance guards,
//   launchers) is wired to exactly one supported name, GREENPT_API_KEY. A
//   differently-named reference must fail the gate with a clear message —
//   in the installer and in the AFK launcher's models.json re-check —
//   instead of installing "successfully" and failing auth at first request.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "envcheck.sh");
const OWNER = resolve(import.meta.dirname, "..", "bin", "lib", "providerkeys.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const AFK = resolve(import.meta.dirname, "..", "bin", "afk.sh");
const TPL_AFK = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "afk.sh.tpl");

function runLib(snippet) {
  return spawnSync("bash", ["-c", `source "$LIB" || exit 9\n${snippet}`, "run"], {
    encoding: "utf8",
    env: { ...process.env, LIB },
  });
}

function withEnvFile(content, fn) {
  const dir = mkdirSync(join(tmpdir(), "envcheck-"), { recursive: true });
  const f = join(dir, ".env");
  if (content !== null) writeFileSync(f, content);
  try {
    return fn(f);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- normalize_env_value: quote stripping + trimming (M8 foundation) ---

test("normalize: a plain value passes through unchanged", () => {
  const r = runLib('normalize_env_value "sk-abc123"');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "sk-abc123");
});

test("normalize: a double-quoted value is unquoted", () => {
  const r = runLib('normalize_env_value \'"PASTE_DEDICATED_GREENPT_KEY_HERE"\'');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "PASTE_DEDICATED_GREENPT_KEY_HERE");
});

test("normalize: a single-quoted value is unquoted", () => {
  const r = runLib("normalize_env_value \"'PASTE_X'\"");
  assert.equal(r.stdout, "PASTE_X");
});

test("normalize: quoted value with outer whitespace is unquoted and trimmed", () => {
  const r = runLib('normalize_env_value " \t\\"PASTE_X\\"  "');
  assert.equal(r.stdout, "PASTE_X");
});

test("normalize: quoted-empty becomes empty", () => {
  const r = runLib('normalize_env_value \'""\'');
  assert.equal(r.stdout, "");
});

test("normalize: whitespace-only becomes empty", () => {
  const r = runLib('normalize_env_value "   "');
  assert.equal(r.stdout, "");
});

test("normalize: an unbalanced quote is left alone (no destructive strip)", () => {
  const r = runLib('normalize_env_value \'"sk-halfquoted\'');
  assert.equal(r.stdout, '"sk-halfquoted');
});

test("normalize: interior spaces are preserved", () => {
  const r = runLib('normalize_env_value \'"a b c"\'');
  assert.equal(r.stdout, "a b c");
});

// --- env_secret_problem: gate classification (never echoes values) ----

test("problem: absent key is 'missing'", () => {
  withEnvFile("GREENPT_API_KEY=real\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "missing");
  });
});

test("problem: empty value is 'missing'", () => {
  withEnvFile("GH_TOKEN=\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "missing");
  });
});

test("problem: whitespace-only value is 'missing' (rejected at the gate)", () => {
  withEnvFile("GH_TOKEN=   \n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "missing");
  });
});

test("problem: quoted-empty value is 'missing' (rejected at the gate)", () => {
  withEnvFile('GH_TOKEN=""\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "missing");
  });
});

test("THE BUG (M8): a double-quoted placeholder is 'placeholder', not ok", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_DEDICATED_GREENPT_KEY_HERE"\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholder");
  });
});

test("M8: a single-quoted placeholder is 'placeholder'", () => {
  withEnvFile("GREENPT_API_KEY='PASTE_X'\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholder");
  });
});

test("M8: an unquoted placeholder is still 'placeholder'", () => {
  withEnvFile("GREENPT_API_KEY=PASTE_DEDICATED_GREENPT_KEY_HERE\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholder");
  });
});

test("M8: a quoted placeholder with padding is 'placeholder'", () => {
  withEnvFile('GREENPT_API_KEY=  "PASTE_X"  \n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholder");
  });
});

test("problem: a real value is 'ok', and stdout is exactly the token (values never echoed)", () => {
  withEnvFile("GH_TOKEN=ghp_realvalue123\nGREENPT_API_KEY=sk-real\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "ok");
    assert.ok(!r.stdout.includes("ghp_realvalue123"), "the value must never be echoed");
  });
});

test("problem: the last KEY= line wins for duplicate keys", () => {
  withEnvFile("GH_TOKEN=PASTE_OLD\nGH_TOKEN=ghp_new\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "ok");
  });
});

// --- env_require_key: the canonical refusal (#56) -----------------------
//
// The refusal wording lives ONLY in the module and must name the key, state
// the reason and state the fix — never echo the value. These tests pin the
// full canonical text (the launchers' equality is asserted on real bytes in
// #57's spawn tests).

function requireKey(file, key) {
  return spawnSync("bash", ["-c", 'source "$LIB" && env_require_key "$1" "$2"', "x", file, key], {
    encoding: "utf8", env: { ...process.env, LIB },
  });
}

test("require: an ok key returns 0 silently", () => {
  withEnvFile("GH_TOKEN=ghp_realvalue123\n", (f) => {
    const r = requireKey(f, "GH_TOKEN");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, "");
  });
});

test("require: a missing key dies with the canonical message (key, reason, fix)", () => {
  withEnvFile("GREENPT_API_KEY=sk-realvalue\n", (f) => {
    const r = requireKey(f, "GH_TOKEN");
    assert.equal(r.status, 1, "any classification problem must die");
    assert.equal(
      r.stderr,
      `ERROR: GH_TOKEN is missing from ${f} — edit ${f} (0600, gitignored) and paste the real key after GH_TOKEN= unquoted (quoted/padded placeholders like KEY="PASTE_…" are caught too), then re-run.\n`,
      "the canonical message must be pinned byte-for-byte (names the key, states the reason, states the fix)",
    );
    assert.ok(!r.stderr.includes("sk-realvalue"), "the value must never be echoed");
  });
});

test("require: a placeholder key (quoted/padded) dies with the canonical message", () => {
  withEnvFile('GH_TOKEN=  "PASTE_DEDICATED_GREENPT_KEY_HERE"  \n', (f) => {
    const r = requireKey(f, "GH_TOKEN");
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      `ERROR: GH_TOKEN in ${f} is a placeholder — replace it with the real key after GH_TOKEN= unquoted (quoted/padded placeholders like KEY="PASTE_…" are caught too), then re-run.\n`,
      "the canonical message must be pinned byte-for-byte (names the key, states the reason, states the fix)",
    );
  });
});

test("require: the module defines no die — a host die() is never overridden", () => {
  const r = runLib('declare -F die >/dev/null && echo DEFINED || echo ABSENT');
  assert.equal(r.stdout, "ABSENT\n", "sourcing envcheck.sh must not clobber a host die() (env_die is the module's own renderer)");
});

// --- env_var_ref_name: the shared env-ref parse (#56, was #39 M9) --------

function refName(value) {
  return spawnSync("bash", ["-c", 'source "$LIB" && env_var_ref_name "$1"', "x", value], {
    encoding: "utf8", env: { ...process.env, LIB },
  });
}

test("ref: $VAR prints the variable name", () => {
  const r = refName("$GREENPT_API_KEY");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "GREENPT_API_KEY");
});

test("ref: ${VAR} prints the variable name", () => {
  const r = refName("${GREENPT_API_KEY}");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "GREENPT_API_KEY");
});

test("ref: brace-dropped variants still yield the name (verdict-preserving, same shape as the old pair)", () => {
  // "${VAR" and "$VAR}" passed the hand-copied regex+sed pair before #56 —
  // every existing verdict must stay exactly as it was.
  for (const v of ["${GREENPT_API_KEY", "$GREENPT_API_KEY}"]) {
    const r = refName(v);
    assert.equal(r.status, 0, `"${v}" must still parse (${r.stderr})`);
    assert.equal(r.stdout, "GREENPT_API_KEY");
  }
});

test("ref: non-refs fail with no output", () => {
  // literal keys, bare names, sigil-less junk, trailing garbage
  for (const v of ["sk-literal-key", "GREENPT_API_KEY", "ghp_x", "${GREENPT_API_KEY}x", "$GREENPT_API_KEY x", "$$GREENPT_API_KEY"])
    {
      const r = refName(v);
      assert.equal(r.status, 1, `"${v}" must fail`);
      assert.equal(r.stdout, "", `"${v}" must print nothing`);
    }
});

test("ref: malformed ${} fails", () => {
  for (const v of ["${}", "${1BAD}", "$1BAD", ""]) {
    const r = refName(v);
    assert.equal(r.status, 1, `"${v}" must fail`);
    assert.equal(r.stdout, "");
  }
});

// --- M9 + wiring: installer gate and AFK launcher preflight ------------

// The key gate's canonical refusal (#56): the exact wording lives only in
// bin/lib/envcheck.sh; the two structural tests below assert the adapters
// call it instead of carrying their own classify/die loops.
test("installer sources the lib and its gate is a thin env_require_key adapter", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/envcheck\.sh"$/m, "installer must source bin/lib/envcheck.sh");
  assert.match(src, /env_require_key "\$ENV_FILE" "\$REQ_KEY"/, "the gate must refuse via env_require_key");
  assert.ok(!src.includes("env_secret_problem"), "no inline classification remains in the installer");
  assert.ok(!src.includes("MISSING_KEYS"), "the old collect-then-die loop must be gone");
  assert.ok(
    !src.includes("Missing/placeholder key(s)"),
    "the old inline per-classification die message must be gone (module-owned wording)",
  );
});

test("M9: the installer refuses a models.json reference to any other var name", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const owner = readFileSync(OWNER, "utf8");
  // #90: the one-supported-name rule lives in the parse owner (a wrong name
  // becomes an unsupported_name violation); the installer renders it.
  assert.match(owner, /PK_SUPPORTED_NAME="GREENPT_API_KEY"/, "the one supported name must be owned by the parse module");
  assert.match(src, /unsupported_name/, "the installer must render the owner's name-rule violation");
  assert.match(src, /wired to that name/, "the die message must name the supported ref");
});

test("env-ref parse is module-owned (#56, #90): no hand-copied regex+sed pair remains", () => {
  const installer = readFileSync(INSTALLER, "utf8");
  const afk = readFileSync(AFK, "utf8");
  const owner = readFileSync(OWNER, "utf8");
  // #90: the installer no longer parses refs at all — the parse owner does,
  // through envcheck.sh's env_var_ref_name; the launcher keeps its own call.
  assert.match(owner, /env_var_ref_name/, "the parse owner must classify refs via env_var_ref_name");
  assert.match(afk, /env_var_ref_name/, "afk.sh must parse refs via env_var_ref_name");
  for (const [name, src] of [["installer", installer], ["afk.sh", afk]]) {
    assert.ok(!src.includes("sed -E 's/^\\$"), `${name} must not carry the hand-copied sed extraction`);
    assert.ok(!src.includes("\\{?[A-Za-z_][A-Za-z0-9_]*\\}?"), `${name} must not carry the hand-copied ref regex`);
  }
  const lib = readFileSync(LIB, "utf8");
  assert.match(lib, /env_var_ref_name\(\)/, "the module must define env_var_ref_name");
});

test("installer ships envcheck.sh into provisioned repos (bin/lib) for the launcher", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /cp "\$SCRIPT_DIR\/lib\/envcheck\.sh" bin\/lib\/envcheck\.sh/, "the lib must be installed next to the generated launchers");
});

test("AFK launcher preflight is a thin env_require_key adapter and re-checks the models.json var name (M9)", () => {
  const src = readFileSync(AFK, "utf8");
  assert.match(src, /source bin\/lib\/envcheck\.sh/, "afk.sh must source the shipped lib");
  assert.match(src, /env_require_key "\$ENVF" "\$k"/, "the preflight must refuse via env_require_key");
  assert.ok(!src.includes("env_secret_problem"), "no inline classification remains in the launcher");
  assert.ok(!src.includes("placeholder $k in $ENVF"), "the old inline per-classification die messages must be gone");
  assert.ok(!src.includes("!= PASTE_*"), "the old quote-blind placeholder check must be gone");
  assert.match(
    src,
    /\[\[ "\$REF_NAME" == "GREENPT_API_KEY" \]\]/,
    "the launcher must re-check the models.json var name against the supported one",
  );
});

test("live bin/afk.sh stays byte-identical to the rendered template (lockstep)", () => {
  // #90: the template's required-key list is a render-time placeholder baked
  // from the parse owner (bin/lib/providerkeys.sh). Render with the names the
  // owner derives from THIS repo's own models.json — the same value the
  // installer passes — and require byte equality with the committed launcher.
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
      'cmp bin/afk.sh.rendered bin/afk.sh\n' +
      'rm -f bin/afk.sh.rendered\n',
      "lockstep", resolve(import.meta.dirname, ".."),
    ],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, `live launcher and rendered template diverged: ${r.stderr}`);
});
