/**
 * env_require_key's canonical refusals (die stays host-owned), env_ref's
 * variable-name extraction, and the key-gate phase's sourcing pin.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { INSTALLER, KEYGATE, LIB, runLib, withEnvFile } from "./envcheck-helpers.mjs";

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
  for (const v of ["${GREENPT_API_KEY", "$GREENPT_API_KEY}"]) {
    const r = refName(v);
    assert.equal(r.status, 0, `"${v}" must still parse (${r.stderr})`);
    assert.equal(r.stdout, "GREENPT_API_KEY");
  }
});

test("ref: non-refs fail with no output", () => {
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


test("the key-gate phase sources the lib; provider keys gate via the store (env_proxy_store_has_keys), GH_TOKEN forwards separately (#357)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const phase = readFileSync(KEYGATE, "utf8");
  assert.match(phase, /^source "\$KEYGATE_DIR\/envcheck\.sh"/m, "the key-gate phase must source bin/lib/envcheck.sh");
  assert.match(phase, /env_proxy_store_has_keys \$PK_REQUIRED_LIST/, "all copied-provider keys checked against the store's provider-keys.env in ONE call (#91, #357)");
  assert.match(phase, /env_require_forward "\$PROXY_STORE_DIR\/forwards\.env" GH_TOKEN/, "GH_TOKEN is demanded from the store's forwards.env (#357)");
  assert.ok(!phase.includes("env_require_key") && !phase.includes("env_require_provider_keys"), "#357: no .env key demand remains in the key-gate phase");
  assert.ok(!phase.includes(".env.example"), "#357: the key-gate phase must not reference .env.example");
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
