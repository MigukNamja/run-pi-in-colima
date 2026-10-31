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
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "envcheck.sh");
const OWNER = resolve(import.meta.dirname, "..", "bin", "lib", "providerkeys.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const KEYGATE = resolve(import.meta.dirname, "..", "bin", "lib", "keygate.sh");
const PHASE = resolve(import.meta.dirname, "..", "bin", "lib", "afkslice.sh");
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

// --- unbalanced-quote placeholders survive stripping (A1, #112) ---------
// normalize_env_value leaves an unbalanced quote alone by design (it cannot
// know which side is stray) — so the gate's classification must refuse any
// value that still carries a quote character after stripping: it reaches
// the API as part of the key exactly like the M8 spellings did.

test("A1: a leading unbalanced quote is refused (new 'quoted' token), not 'ok'", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_DEDICATED_GREENPT_KEY_HERE\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "quoted");
  });
});

test("A1: a single-quote leading stray is refused too", () => {
  withEnvFile("GREENPT_API_KEY='PASTE_X\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "quoted");
  });
});

test("A1: a trailing stray quote on an otherwise-real value is refused (fail closed)", () => {
  withEnvFile('GREENPT_API_KEY=sk-abc123"\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "quoted");
  });
});

test("A1: balanced-quote and padded placeholder variants are still 'placeholder' — no regression", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_X"\nGH_TOKEN=\'PASTE_Y\'\n', (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY && env_secret_problem "$1" GH_TOKEN', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "placeholderplaceholder"); // printf '%s' — no newline between the two calls
  });
});

test("A1: a real unquoted value stays 'ok' — the new refusal must not over-block", () => {
  withEnvFile("GREENPT_API_KEY=sk-real-value_123\n", (f) => {
    const r = spawnSync("bash", ["-c", 'source "$LIB" && env_secret_problem "$1" GREENPT_API_KEY', "x", f], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.stdout, "ok");
  });
});

// --- .env 0600 hygiene: one module-owned rule, launcher parity (#114) ------
// Promoted to fail-closed in #126: the launchers REFUSE via the module's
// env_check_permissions (interface tests above); the installer applies the
// SAME rule by repair (chmod 600 every run). The warn-only env_warn_perms
// adapter is gone — the #114-era module tests are superseded by the #126
// interface tests (absent / non-0600 / 0600) and the executed launcher
// parity in test/keygate.test.mjs.

// --- #126: the key gate's remaining checks become module-owned -------------
//
// Two new interface functions, red first:
//   env_check_permissions ENVFILE — the .env 0600 + existence rule goes
//   fail-closed for the launchers (was warn-only parity, #114): absent and
//   wrong-mode each get one canonical message; the fix is one chmod (the
//   installer applies the SAME rule by repair — chmod 600 every run).
//   env_assert_key_agreement MODELS_JSON BAKED_NAME... — the launcher-time
//   guard that the sandbox models.json and the baked key names still agree:
//   every provider's apiKey must be absent, the keyless sentinel, or an
//   env-var reference naming a baked name (via env_var_ref_name — one
//   owner); empty string, !command and literals refuse naming the provider
//   and the reason-class; the declared-name set must equal the baked set.
//   Subsumes #113/#124's launcher-side EMPTY_KEYED checks and the hand-
//   copied three-way equality blocks (deleted from both templates).

const TPL_TUI = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "tui.sh.tpl");
const AGREE_MODELS = JSON.stringify({
  providers: {
    greenpt: { apiKey: "$GREENPT_API_KEY" },
    tensorx: { apiKey: "${TENSORX_API_KEY}" },
    splash: { apiKey: "no key required" },
    omega: {},
  },
});

function withModels(body, fn) {
  const dir = mkdirSync(join(tmpdir(), "envagree-"), { recursive: true });
  const f = join(dir, "models.json");
  writeFileSync(f, body);
  try {
    return fn(f);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("#126: env_check_permissions refuses an absent .env — file named, fix stated", () => {
  const r = runLib(`env_check_permissions "${join(tmpdir(), "envcheck-nope", ".env")}"`);
  assert.equal(r.status, 1, "absent must refuse (fail-closed), not warn");
  assert.match(r.stderr, /ERROR: /, "the module owns the refusal rendering");
  assert.match(r.stderr, /missing/);
  assert.match(r.stderr, /envcheck-nope\/\.env/, "the message names the file");
  assert.match(r.stderr, /re-run/, "the message states the fix");
});

test("#126: env_check_permissions refuses a non-0600 .env — file named, fix stated, value never echoed", () => {
  withEnvFile("GREENPT_API_KEY=sk_realvalue123\n", (f) => {
    chmodSync(f, 0o644);
    const r = runLib(`env_check_permissions "${f}"`);
    assert.equal(r.status, 1, "a group/other-readable .env must refuse, not warn");
    assert.match(r.stderr, /is not 0600 — chmod 600/);
    assert.ok(r.stderr.includes(f), "the message names the file");
    assert.ok(!r.stderr.includes("sk_realvalue123"), "the value must never be echoed");
  });
});

test("#126: env_check_permissions passes a 0600 .env silently", () => {
  withEnvFile("GREENPT_API_KEY=sk_x\n", (f) => {
    chmodSync(f, 0o600);
    const r = runLib(`env_check_permissions "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
  });
});

test("#126: env_assert_key_agreement passes full agreement — refs naming baked names, sentinel, absent field", () => {
  withModels(AGREE_MODELS, (m) => {
    const r = runLib(`env_assert_key_agreement "${m}" GREENPT_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
  });
});

test("#126: env_assert_key_agreement refuses an empty-string apiKey — provider named, before any build", () => {
  withModels(JSON.stringify({ providers: { greenpt: { apiKey: "" }, tensorx: { apiKey: "${TENSORX_API_KEY}" } } }), (m) => {
    const r = runLib(`env_assert_key_agreement "${m}" GREENPT_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /empty-string apiKey/);
    assert.match(r.stderr, /greenpt/);
    assert.match(r.stderr, /re-run/, "the message states the fix");
  });
});

test("#126: env_assert_key_agreement refuses a !command credential — provider named", () => {
  withModels(JSON.stringify({ providers: { greenpt: { apiKey: "!cat /tmp/secret" } } }), (m) => {
    const r = runLib(`env_assert_key_agreement "${m}" GREENPT_API_KEY`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /!command/);
    assert.match(r.stderr, /greenpt/);
    assert.ok(!r.stderr.includes("/tmp/secret"), "the value must never be echoed");
  });
});

test("#126: env_assert_key_agreement refuses a literal credential — provider named", () => {
  withModels(JSON.stringify({ providers: { greenpt: { apiKey: "sk-literal-key-value" } } }), (m) => {
    const r = runLib(`env_assert_key_agreement "${m}" GREENPT_API_KEY`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /neither an env-var reference nor the keyless sentinel/);
    assert.match(r.stderr, /greenpt/);
    assert.ok(!r.stderr.includes("sk-literal-key-value"), "the value must never be echoed");
  });
});

test("#126: env_assert_key_agreement refuses a declared set that differs from the baked set — both named, remedy given", () => {
  withModels(JSON.stringify({ providers: { greenpt: { apiKey: "$WRONG_API_KEY" } } }), (m) => {
    const r = runLib(`env_assert_key_agreement "${m}" GREENPT_API_KEY`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /declares key refs \[WRONG_API_KEY\]/);
    assert.match(r.stderr, /built for \[GREENPT_API_KEY\]/);
    assert.match(r.stderr, /re-run bin\/init-repo\.sh/);
  });
});

test("#126: env_assert_key_agreement refuses a missing models.json explicitly (no silent pass)", () => {
  const r = runLib(`env_assert_key_agreement "${join(tmpdir(), "envagree-nope", "models.json")}" GREENPT_API_KEY`);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing/);
  assert.match(r.stderr, /envagree-nope\/models\.json/, "the message names the file");
});

test("#126: env_assert_key_agreement refuses an unparseable models.json explicitly (no silent pass)", () => {
  withModels("{not json", (m) => {
    const r = runLib(`env_assert_key_agreement "${m}" GREENPT_API_KEY`);
    assert.equal(r.status, 1, "malformed JSON must refuse, never pass");
    assert.match(r.stderr, /models\.json/, "the refusal names the file");
  });
});

test("#126: env_assert_key_agreement refuses explicitly when node is absent (fail-closed, no silent pass)", () => {
  withModels(AGREE_MODELS, (m) => {
    // Absolute bash + a PATH with no node: the JSON walk must fail loudly,
    // not "agree" silently.
    const r = spawnSync("/bin/bash", ["-c", 'source "$LIB" || exit 9\nenv_assert_key_agreement "$1" GREENPT_API_KEY', "run", "--", m], {
      encoding: "utf8",
      env: { ...process.env, PATH: "/nonexistent-envcheck-stub", LIB },
    });
    assert.equal(r.status, 1, "a missing node must refuse, never pass");
    assert.match(r.stderr, /node not found/);
  });
});

test("#126: both launcher templates call the same module checks in the same order — and no hand-copied blocks", () => {
  const seq = [
    /env_check_permissions "\$ENVF"/,
    /env_require_provider_keys "\$ENVF" __PROVIDER_KEY_NAMES__/,
    /env_require_key "\$ENVF" GH_TOKEN/,
    /env_assert_key_agreement "\$MODELS" __PROVIDER_KEY_NAMES__/,
  ];
  for (const tpl of [TPL_AFK, TPL_TUI]) {
    const src = readFileSync(tpl, "utf8");
    let last = -1;
    for (const re of seq) {
      const i = src.search(re);
      assert.ok(i > last, `${tpl} must call env_check_permissions → env_require_provider_keys → env_require_key GH_TOKEN → env_assert_key_agreement, in that order (missing: ${re})`);
      last = i;
    }
    for (const gone of ["env_warn_perms", "EMPTY_KEYED", "DECLARED=", "BAD_BAKED"]) {
      assert.ok(!src.includes(gone), `${tpl} must not keep the hand-copied ${gone} block — the module owns the check (#126)`);
    }
  }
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
test("the key-gate phase sources the lib; provider keys gate via env_require_provider_keys, GH_TOKEN stays separate", () => {
  // #131: the validation matrix moved into the key-gate phase module; #154
  // then removed the installer's vestigial source line (the installer calls
  // nothing from this lib — the phase sources its own dependencies).
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(phase, /^source "\$KEYGATE_DIR\/envcheck\.sh"/m, "the key-gate phase must source bin/lib/envcheck.sh");
  assert.match(phase, /env_require_provider_keys "\$ENV_FILE" \$PK_REQUIRED_LIST/, "all copied-provider keys in ONE combined call (#91)");
  assert.match(phase, /env_require_key "\$ENV_FILE" GH_TOKEN/, "GH_TOKEN keeps its own canonical env_require_key refusal");
  for (const [name, body] of [["installer", src], ["key-gate phase", phase]]) {
    assert.ok(!body.includes("env_secret_problem"), `no inline classification remains in the ${name}`);
    assert.ok(!body.includes("MISSING_KEYS"), `the old collect-then-die loop must be gone from the ${name}`);
    assert.ok(
      !body.includes("Missing/placeholder key(s)"),
      `the old inline per-classification die message must be gone from the ${name} (module-owned wording)`,
    );
    assert.ok(!body.includes("for REQ_KEY in \${PK_REQUIRED}"), `the per-key loop is gone from the ${name} — the module collects the refusal (#91)`);
  }
});

test("A1: require an unbalanced-quoted placeholder dies canonically — key, reason, fix, value never echoed", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_DEDICATED_GREENPT_KEY_HERE\n', (f) => {
    const r = requireKey(f, "GREENPT_API_KEY");
    assert.equal(r.status, 1, "the unbalanced-quote spelling must be refused, not baked");
    assert.equal(
      r.stderr,
      `ERROR: GREENPT_API_KEY in ${f} still carries a quote character after quote stripping — an unbalanced quote is left in the value verbatim and reaches the API as part of the key. Paste the real key after GREENPT_API_KEY= unquoted, then re-run.\n`,
      "the canonical message must be pinned byte-for-byte (names the key, states the reason, states the fix)",
    );
    assert.ok(!r.stderr.includes("PASTE_DEDICATED_GREENPT_KEY_HERE"), "the value must never be echoed");
  });
});

// --- env_require_provider_keys: the copied-providers one-refusal gate (#91) ---

const GATE = 'env_require_provider_keys "$1" $2';

test("provider gate: all keys present → silent ok", () => {
  withEnvFile("GREENPT_API_KEY=sk_x\nTENSORX_API_KEY=sk_y\n", (f) => {
    const r = runLib(`env_require_provider_keys "${f}" GREENPT_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
  });
});

test("provider gate: two missing keys → ONE refusal naming both, the file, and no values", () => {
  withEnvFile("GH_TOKEN=ghp_x\n", (f) => {
    const r = runLib(`env_require_provider_keys "${f}" GREENPT_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 1);
    const msg = r.stderr;
    assert.match(msg, /2 provider key\(s\) missing or placeholder/);
    assert.match(msg, /GREENPT_API_KEY is missing/);
    assert.match(msg, /TENSORX_API_KEY is missing/);
    assert.match(msg, /edit .*\.env/);
    assert.ok(!msg.includes("ghp_x"), "values are never echoed");
  });
});

test("provider gate: quoted placeholder caught (M8 parity), missing-file classified as missing", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_GREENPT_KEY"\n', (f) => {
    const r = runLib(`env_require_provider_keys "${f}" GREENPT_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /GREENPT_API_KEY in .* is a placeholder/);
    assert.match(r.stderr, /TENSORX_API_KEY is missing/);
  });
  const r = runLib(`env_require_provider_keys "${join(tmpdir(), "envcheck-nope", ".env")}" GREENPT_API_KEY`);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /GREENPT_API_KEY is missing/);
});

test("A1: unbalanced-quoted + missing keys → ONE refusal naming both, with the quoted-fix line", () => {
  withEnvFile('GREENPT_API_KEY="PASTE_GREENPT_KEY\n', (f) => {
    const r = runLib(`env_require_provider_keys "${f}" GREENPT_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 1);
    const msg = r.stderr;
    assert.match(msg, /2 provider key\(s\) missing or placeholder/);
    assert.match(msg, /GREENPT_API_KEY in .* still carries a quote character/);
    assert.match(msg, /paste the real key after GREENPT_API_KEY= unquoted/);
    assert.match(msg, /TENSORX_API_KEY is missing/);
    assert.ok(!msg.includes("PASTE_GREENPT_KEY"), "values are never echoed");
  });
});

test("provider gate with no names (all-keyless repo): silent ok", () => {
  withEnvFile("GH_TOKEN=ghp_x\n", (f) => {
    const r = runLib(`env_require_provider_keys "${f}"`);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("GH_TOKEN keeps env_require_key's byte-identical refusal (not the combined gate)", () => {
  withEnvFile("GREENPT_API_KEY=sk_x\n", (f) => {
    const r = runLib(`env_require_key "${f}" GH_TOKEN`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /GH_TOKEN is missing from/);
  });
});

 test("--yes never bypasses the key gate (provisioning stops before any provisioning step)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  // The gate lines must sit OUTSIDE any YES conditional: scan for the gate
  // call and confirm no "if [[ \"$YES\"" guards wrap it.
  const gate = src.indexOf('env_require_provider_keys "$ENV_FILE"');
  const before = src.slice(Math.max(0, gate - 400), gate);
  assert.ok(!/if \[\[ "\$YES/.test(before), "the provider key gate must run unconditionally");
});

test("M9→#91: the parse owner renders the canonical-family refusals (#125: module-owned)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const owner = readFileSync(OWNER, "utf8");
  // #91: the canonical-name rule lives in the parse owner (a non-family
  // reference becomes a noncanonical_name violation); since #125 the RENDER
  // lives there too — the installer dies on the module-rendered verdict.
  assert.match(owner, /noncanonical_name/, "the family rule must be owned by the parse module");
  assert.ok(!owner.includes("PK_SUPPORTED_NAME"), "the single-supported-name constant is gone (#91)");
  assert.match(owner, /derived from the provider name/, "the module's render explains the derivation");
  // #131: the die (and its policy header) moved into the key-gate phase module.
  assert.match(readFileSync(KEYGATE, "utf8"), /:\$PK_REFUSAL_TEXT"/, "the key-gate phase dies on the module-rendered verdict (#125, #131)");
});

test("env-ref parse is module-owned (#56, #90, #91): no hand-copied regex+sed pair remains", () => {
  const installer = readFileSync(INSTALLER, "utf8");
  const afk = readFileSync(AFK, "utf8");
  const owner = readFileSync(OWNER, "utf8");
  // #90: the installer no longer parses refs at all — the parse owner does,
  // through envcheck.sh's env_var_ref_name; #126 moved the launcher-side
  // classification into the module too (env_assert_key_agreement), so NO
  // adapter re-implements the ref shape any more.
  assert.match(owner, /env_var_ref_name/, "the parse owner must classify refs via env_var_ref_name");
  assert.ok(!afk.includes("env_var_ref_name"), "afk.sh must not classify refs itself (#126: the module's agreement check owns the shape)");
  for (const [name, src] of [["installer", installer], ["afk.sh", afk]]) {
    assert.ok(!src.includes("sed -E 's/^\\$"), `${name} must not carry the hand-copied sed extraction`);
    assert.ok(!src.includes("\\{?[A-Za-z_][A-Za-z0-9_]*\\}?"), `${name} must not carry the hand-copied ref regex`);
  }
  const lib = readFileSync(LIB, "utf8");
  assert.match(lib, /env_var_ref_name\(\)/, "the module must define env_var_ref_name");
});

test("installer ships envcheck.sh into provisioned repos (bin/lib) for the launcher", () => {
  // #127: the ship step moved into the AFK phase module (one entry function);
  // #152 C1: the ship step is shipmanifest_ship iterating the single-owner
  // list (bin/lib/shipmanifest.sh) — coverage of every lib entry is pinned
  // behaviorally in test/shippedmanifest.test.mjs.
  const phase = readFileSync(PHASE, "utf8");
  assert.match(phase, /shipmanifest_ship "\$SCRIPT_DIR"/, "the lib must be installed next to the generated launchers (by the AFK phase, via the shipped-set module)");
});

test("AFK launcher preflight gates via the module — the four module-owned checks, no hand-copied blocks (#126)", () => {
  const src = readFileSync(AFK, "utf8");
  assert.match(src, /source bin\/lib\/envcheck\.sh/, "afk.sh must source the shipped lib");
  // The collapse (#126): the launcher calls the module checks IN ORDER —
  // permissions, collect-all provider keys, GH_TOKEN, agreement — and keeps
  // NO hand-copied equivalents (they were the drift the module exists to
  // prevent).
  let last = -1;
  for (const re of [
    /env_check_permissions "\$ENVF"/,
    /env_require_provider_keys "\$ENVF" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/,
    /env_require_key "\$ENVF" GH_TOKEN/,
    /env_assert_key_agreement "\$MODELS" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY/,
  ]) {
    const i = src.search(re);
    assert.ok(i > last, `afk.sh must call the module checks in order (missing: ${re})`);
    last = i;
  }
  for (const gone of ["env_warn_perms", "EMPTY_KEYED", "DECLARED=", "BAD_BAKED", 'env_require_key "$ENVF" "$k"']) {
    assert.ok(!src.includes(gone), `afk.sh must not keep the hand-copied ${gone} block (#126)`);
  }
  assert.ok(!src.includes("env_secret_problem"), "no inline classification remains in the launcher");
  assert.ok(!src.includes("placeholder $k in $ENVF"), "the old inline per-classification die messages must be gone");
  assert.ok(!src.includes("!= PASTE_*"), "the old quote-blind placeholder check must be gone");
  assert.ok(!src.includes('"$REF_NAME" == "GREENPT_API_KEY"'), "the hardcoded M9 re-check must be gone");
  // ADR-0007: the byte-compare smoke is GONE — config is mounted, not baked.
  assert.ok(!src.includes('cmp -s - "$MODELS"'), "no baked-config byte-compare may remain (config is mounted, not baked)");
  // The shape refusal's wording moved module-side (#126), so no inline
  // classification or DECLARED/EXPECTED block may survive in the launcher.
  assert.ok(!src.includes("neither an env-var reference nor the keyless sentinel"), "the shape refusal must not be restated launcher-side (#126)");
  assert.ok(!src.includes("providers.greenpt"), "no provider-name probe may remain in the launcher");
  assert.match(readFileSync(LIB, "utf8"), /neither an env-var reference nor the keyless sentinel/, "the shape refusal's wording lives ONLY in the module (#126)");
});

test("live bin/afk.sh stays byte-identical to the rendered template (lockstep)", () => {
  // #90: the template's required-key list is a render-time placeholder baked
  // from the parse owner (bin/lib/providerkeys.sh). Render with the names the
  // owner derives from THIS repo's own models.json — the same value the
  // installer passes — and require byte equality with the committed launcher.
  // #138: models.json is machine-local, so the committed fixture is the leg a
  // fresh clone (and CI) runs; both are rendered where both exist.
  const root = resolve(import.meta.dirname, "..");
  const modelsFiles = [".sandcastle/models.json", "test/fixtures/models.json"].filter((p) => existsSync(join(root, p)));
  assert.ok(modelsFiles.length > 0, "no models.json to render from — the committed fixture must exist");
  for (const models of modelsFiles) {
    const r = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail\n' +
        'cd "$1"\n' +
        'source bin/lib/render.sh\n' +
        'source bin/lib/sentences.sh\n' +
        'source bin/lib/providerkeys.sh\n' +
        'pk_parse "$2"\n' +
        '[[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "$2 is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }\n' +
        'render_template bin/afk.sh.rendered bin/lib/tpl/afk.sh.tpl "PROVIDER_KEY_NAMES=$PK_REQUIRED_LIST" "${SENTENCE_ARGS[@]}"\n' +
        'cmp bin/afk.sh.rendered bin/afk.sh\n' +
        'rm -f bin/afk.sh.rendered\n',
        "lockstep", root, models,
      ],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 0, `live launcher and rendered template diverged (${models}): ${r.stderr}`);
  }
});

// --- #219: env_require_launcher_keys — the launcher-scoped required-key gate
//
// The interactive sandbox needs a key the AFK slice deliberately does not:
// TAILSCALE_AUTHKEY (the sandbox's tailnet join key). The launcher declares
// the requirement at its own call site; the module owns the classification
// and the canonical refusal (env_require_key's wording, unchanged). The
// declaration is launcher-scoped by construction: a launcher that never
// calls this never learns the key name — asserted statically below on the
// committed AFK launcher and its template.

test("#219: env_require_launcher_keys passes silently when every declared key is real", () => {
  withEnvFile("GH_TOKEN=ghp_valid\nTAILSCALE_AUTHKEY=tskey-auth-sandbox-realvalue\n", (f) => {
    chmodSync(f, 0o600);
    const r = runLib(`env_require_launcher_keys "${f}" TAILSCALE_AUTHKEY`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
  });
});

test("#219: env_require_launcher_keys refuses a missing TAILSCALE_AUTHKEY with the canonical wording", () => {
  withEnvFile("GH_TOKEN=ghp_valid\n", (f) => {
    chmodSync(f, 0o600);
    const r = runLib(`env_require_launcher_keys "${f}" TAILSCALE_AUTHKEY`);
    assert.equal(r.status, 1, "missing launcher key must refuse");
    assert.match(r.stderr, /ERROR: /, "the module owns the refusal rendering");
    assert.match(r.stderr, /TAILSCALE_AUTHKEY/);
    assert.match(r.stderr, /is missing from/);
    assert.match(r.stderr, /re-run/, "the message states the fix");
  });
});

test("#219: env_require_launcher_keys refuses a quoted/padded placeholder (M8 semantics carry over)", () => {
  withEnvFile('TAILSCALE_AUTHKEY=  "PASTE_A_REAL_TAILSCALE_KEY"  \n', (f) => {
    chmodSync(f, 0o600);
    const r = runLib(`env_require_launcher_keys "${f}" TAILSCALE_AUTHKEY`);
    assert.equal(r.status, 1, "placeholder must refuse");
    assert.match(r.stderr, /is a placeholder/);
    assert.ok(!r.stderr.includes("PASTE_A_REAL_TAILSCALE_KEY\"") || r.stderr.includes("KEY=\"PASTE_"), "only the classification token, never the raw value");
  });
});

test("#219: launcher-scoped by construction — tui declares TAILSCALE_AUTHKEY, afk never learns the name", () => {
  const tuiTpl = readFileSync(TPL_TUI, "utf8");
  const tuiLive = readFileSync(resolve(import.meta.dirname, "..", "bin", "tui.sh"), "utf8");
  const afkTpl = readFileSync(TPL_AFK, "utf8");
  const afkLive = readFileSync(AFK, "utf8");
  for (const [name, src] of [["tui.sh.tpl", tuiTpl], ["bin/tui.sh", tuiLive]]) {
    assert.match(src, /env_require_launcher_keys "\$ENVF" TAILSCALE_AUTHKEY/, `${name} must declare the launcher-scoped key`);
  }
  for (const [name, src] of [["afk.sh.tpl", afkTpl], ["bin/afk.sh", afkLive]]) {
    assert.ok(!src.includes("TAILSCALE_AUTHKEY"), `${name} must never reference the tui-scoped key (D5: afk.sh excluded)`);
    assert.ok(!src.includes("env_require_launcher_keys"), `${name} must not use the launcher-scoped gate at all`);
  }
});
