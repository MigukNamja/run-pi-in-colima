import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderableModelsFiles } from "./lib/modelsmodes.mjs";

const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "envcheck.sh");
const OWNER = resolve(import.meta.dirname, "..", "bin", "lib", "providerkeys.sh");
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const KEYGATE = resolve(import.meta.dirname, "..", "bin", "lib", "keygate.sh");
const PHASE = resolve(import.meta.dirname, "..", "bin", "lib", "afkslice.sh");
const AFK = resolve(import.meta.dirname, "..", "bin", "afk.sh");
const TPL_AFK = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "afk.sh.tpl");
const LAUNCHERLIB = resolve(import.meta.dirname, "..", "bin", "lib", "launcherlib.sh");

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

const HOST_MODELS = JSON.stringify({
  providers: {
    greenpt: {
      baseUrl: "https://api.greenpt.invalid/v1",
      apiKey: "${GREENPT_API_KEY}",
      models: [{ id: "glm-test" }],
    },
  },
});
const PROXY_MODELS = JSON.stringify({
  providers: {
    greenpt: {
      baseUrl: "https://api.greenpt.invalid/v1",
      apiKey: "no key required",
      models: [{ id: "glm-test" }],
    },
  },
});

function withProxyFixture(fn, { staged = PROXY_MODELS, env = "GH_TOKEN=github_pat_e2e\n", store = { "GREENPT_API_KEY": "sk-store-e2e" }, forwards = "GH_TOKEN=github_pat_e2e\n" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "keygate-proxy-"));
  const home = join(root, "home");
  const repo = join(root, "repo");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  mkdirSync(join(repo, ".sandcastle"), { recursive: true });
  mkdirSync(join(home, ".sandcastle-secrets"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), HOST_MODELS);
  writeFileSync(join(repo, ".sandcastle", "models.json"), staged);
  writeFileSync(join(repo, ".sandcastle", ".env"), env);
  chmodSync(join(repo, ".sandcastle", ".env"), 0o600);
  writeFileSync(join(repo, ".sandcastle", ".gitignore"), ".env\nmodels.json\n");
  if (store !== null) {
    let pk = "";
    for (const [k, v] of Object.entries(store)) pk += `${k}=${v}\n`;
    writeFileSync(join(home, ".sandcastle-secrets", "provider-keys.env"), pk);
    chmodSync(join(home, ".sandcastle-secrets", "provider-keys.env"), 0o600);
    writeFileSync(join(home, ".sandcastle-secrets", "providers.json"), JSON.stringify({ version: 1, providers: { greenpt: { upstream: "https://api.greenpt.invalid/v1", port: 18434, apiKeyEnv: "GREENPT_API_KEY" } } }));
    if (forwards !== null) {
      writeFileSync(join(home, ".sandcastle-secrets", "forwards.env"), forwards);
      chmodSync(join(home, ".sandcastle-secrets", "forwards.env"), 0o600);
    }
  }
  const proxylifecycle = resolve(import.meta.dirname, "..", ".sandcastle", "proxylifecycle.mjs");
  copyFileSync(proxylifecycle, join(repo, ".sandcastle", "proxylifecycle.mjs"));
  copyFileSync(resolve(import.meta.dirname, "..", ".sandcastle", "forwards.mjs"), join(repo, ".sandcastle", "forwards.mjs"));
  try {
    return fn({ root, home, repo, envf: join(repo, ".sandcastle", ".env"), staged: join(repo, ".sandcastle", "models.json") });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const KEYGATE_PRELUDE = [
  'info() { printf "%s\\n" "$*"; }',
  'warn() { printf "%s\\n" "WARNING: $*" >&2; }',
  'die() { printf "%s\\n" "ERROR: $*" >&2; exit 1; }',
  'have() { command -v "$1" >/dev/null 2>&1; }',
].join("\n");

function runKeyGatePhase(repo, home) {
  return spawnSync("bash", ["-c", [
    KEYGATE_PRELUDE,
    `source ${JSON.stringify(KEYGATE)} || exit 9`,
    `REPO=${JSON.stringify(repo)}`,
    "MODEL=greenpt/glm-test",
    "MODEL_EXPLICIT=1",
    "THINKING=medium",
    "phase_key_gate",
  ].join("\n"), "run"], {
    encoding: "utf8",
    env: { ...process.env, HOME: home },
  });
}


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
    assert.equal(r.stdout, "placeholderplaceholder");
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

test("#126/#357: env_check_permissions refuses an absent file — file named, the store named as the one credential source", () => {
  const r = runLib(`env_check_permissions "${join(tmpdir(), "envcheck-nope", ".env")}"`);
  assert.equal(r.status, 1, "absent must refuse (fail-closed), not warn");
  assert.match(r.stderr, /ERROR: /, "the module owns the refusal rendering");
  assert.match(r.stderr, /missing/);
  assert.match(r.stderr, /envcheck-nope\/\.env/, "the message names the file");
  assert.match(r.stderr, /credential-proxy store at .* is the one credential source \(ADR-0020\)/, "#357: the store is named as the one credential source");
  assert.match(r.stderr, /bin\/bootstrap-store\.sh/, "the remedy names the store writer");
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
    const r = spawnSync("/bin/bash", ["-c", 'source "$LIB" || exit 9\nenv_assert_key_agreement "$1" GREENPT_API_KEY', "run", "--", m], {
      encoding: "utf8",
      env: { ...process.env, PATH: "/nonexistent-envcheck-stub", LIB },
    });
    assert.equal(r.status, 1, "a missing node must refuse, never pass");
    assert.match(r.stderr, /node not found/);
  });
});

test("#126/#357: both launcher templates call the no-arg shared preflight, which owns the module-check order — no hand-copied blocks", () => {
  const seq = [
    /\[\[ ! -f "\$PROXY_STORE_DIR\/providers\.json" \]\]/,
    /node \.sandcastle\/proxylifecycle\.mjs check/,
    /env_check_permissions "\$ENVF"/,
    /env_store_provider_key_names "\$PROXY_STORE_DIR\/providers\.json"/,
    /env_refuse_proxy_provider_env_entries "\$ENVF" "\$MODELS" \$PROVIDER_KEYS/,
    /env_refuse_proxy_valued_nonprovider_entries "\$ENVF" "\$FWD" \$PROVIDER_KEYS/,
    /env_refuse_proxy_provider_forward_entries "\$FWD" \$PROVIDER_KEYS/,
    /env_require_forward "\$FWD" GH_TOKEN/,
    /env_check_forward_names "\$ENVF" "\$FWD"/,
    /env_assert_key_agreement "\$MODELS"/,
  ];
  const lib = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "launcherlib.sh"), "utf8");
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


const GATE = 'env_proxy_store_has_keys "$1"';

test("#357 store gate: all keys present in provider-keys.env → silent ok", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-storegate-"));
  try {
    writeFileSync(join(dir, "provider-keys.env"), "GREENPT_API_KEY=sk_x\nTENSORX_API_KEY=sk_y\n");
    chmodSync(join(dir, "provider-keys.env"), 0o600);
    const r = spawnSync("bash", ["-c", `source "$LIB" || exit 9\nRPI_PROXY_STORE_DIR="$1" env_proxy_store_has_keys GREENPT_API_KEY TENSORX_API_KEY`, "run", dir], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#357 store gate: a missing key fails and names nothing but the exit (the installer's die renders the store path + remedy)", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-storegate-"));
  try {
    writeFileSync(join(dir, "provider-keys.env"), "GREENPT_API_KEY=sk_x\n");
    chmodSync(join(dir, "provider-keys.env"), 0o600);
    const r = spawnSync("bash", ["-c", `source "$LIB" || exit 9\nRPI_PROXY_STORE_DIR="$1" env_proxy_store_has_keys GREENPT_API_KEY TENSORX_API_KEY`, "run", dir], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 1, "a missing named key must fail");
    assert.equal(r.stdout, "", "the store gate prints nothing — the die owns the message");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#357 store gate: an empty value is not a supply (KEY=. fails the non-empty grep)", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-storegate-"));
  try {
    writeFileSync(join(dir, "provider-keys.env"), "GREENPT_API_KEY=\n");
    const r = spawnSync("bash", ["-c", `source "$LIB" || exit 9\nRPI_PROXY_STORE_DIR="$1" env_proxy_store_has_keys GREENPT_API_KEY`, "run", dir], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 1, "an empty store value must fail");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#357: env_store_provider_key_names derives the sweep names from the store's providers.json — one literal, one derivation", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-storenames-"));
  try {
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: { greenpt: { apiKeyEnv: "GREENPT_API_KEY" }, tensorx: { apiKeyEnv: "TENSORX_API_KEY" }, omega: {} } }));
    const r = runLib(`env_store_provider_key_names "${join(dir, "providers.json")}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split("\n"), ["GREENPT_API_KEY", "TENSORX_API_KEY"]);
    writeFileSync(join(dir, "keyless.json"), JSON.stringify({ version: 1, providers: { splash: { apiKeyEnv: "" } } }));
    const r2 = runLib(`env_store_provider_key_names "${join(dir, "keyless.json")}"`);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, "", "a keyless store yields no names — the sweeps run nameless and pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#357: env_store_provider_key_names fails closed on a malformed or missing providers.json", () => {
  const r1 = runLib(`env_store_provider_key_names "${join(tmpdir(), "envcheck-storenames-none", "providers.json")}"`);
  assert.equal(r1.status, 1, "a missing providers.json must fail");
  const dir = mkdtempSync(join(tmpdir(), "envcheck-storenames-"));
  try {
    writeFileSync(join(dir, "providers.json"), "{not json");
    const r2 = runLib(`env_store_provider_key_names "${join(dir, "providers.json")}"`);
    assert.equal(r2.status, 1, "a malformed providers.json must fail");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GH_TOKEN keeps env_require_key's byte-identical refusal (not the combined gate)", () => {
  withEnvFile("GREENPT_API_KEY=sk_x\n", (f) => {
    const r = runLib(`env_require_key "${f}" GH_TOKEN`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /GH_TOKEN is missing from/);
  });
});

 test("--yes never bypasses the key gate (provisioning stops at the gate before any provisioning step)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const gate = src.indexOf("errtrap_phase \"key gate");
  assert.ok(gate > -1, "the installer must run the key gate under its error-trap phase label");
  const before = src.slice(Math.max(0, gate - 400), gate);
  assert.ok(!/if \[\[ "\$YES/.test(before), "the key gate must run unconditionally — --yes gates only the destructive --clean confirm");
  assert.match(src, /^phase_key_gate$/m, "the installer invokes the key-gate phase directly");
});

test("M9→#91: the parse owner renders the canonical-family refusals (#125: module-owned)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const owner = readFileSync(OWNER, "utf8");
  assert.match(owner, /noncanonical_name/, "the family rule must be owned by the parse module");
  assert.ok(!owner.includes("PK_SUPPORTED_NAME"), "the single-supported-name constant is gone (#91)");
  assert.match(owner, /derived from the provider name/, "the module's render explains the derivation");
  assert.match(readFileSync(KEYGATE, "utf8"), /:\$PK_REFUSAL_TEXT"/, "the key-gate phase dies on the module-rendered verdict (#125, #131)");
});

test("env-ref parse is module-owned (#56, #90, #91): no hand-copied regex+sed pair remains", () => {
  const installer = readFileSync(INSTALLER, "utf8");
  const afk = readFileSync(AFK, "utf8");
  const owner = readFileSync(OWNER, "utf8");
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
  const phase = readFileSync(PHASE, "utf8");
  assert.match(phase, /shipmanifest_ship "\$SCRIPT_DIR"/, "the lib must be installed next to the generated launchers (by the AFK phase, via the shipped-set module)");
});

test("AFK launcher preflight gates via the module — the store-owned checks, no hand-copied blocks (#126, #357)", () => {
  const lib = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "launcherlib.sh"), "utf8");
  assert.match(lib, /source bin\/lib\/envcheck\.sh/, "launcherlib.sh must source the shipped lib");
  let last = -1;
  for (const re of [
    /\[\[ ! -f "\$PROXY_STORE_DIR\/providers\.json" \]\]/,
    /node \.sandcastle\/proxylifecycle\.mjs check/,
    /env_store_provider_key_names "\$PROXY_STORE_DIR\/providers\.json"/,
    /env_refuse_proxy_provider_env_entries "\$ENVF" "\$MODELS" \$PROVIDER_KEYS/,
    /env_assert_key_agreement "\$MODELS"/,
  ]) {
    const i = lib.search(re);
    assert.ok(i > last, `launcherlib.sh must call the module checks in order (missing: ${re})`);
    last = i;
  }
  assert.match(readFileSync(AFK, "utf8"), /^launcher_preflight$/m, "bin/afk.sh must call the shared preflight with no arguments (#357: the store owns the names)");
  assert.match(readFileSync(resolve(import.meta.dirname, "..", "bin", "tui.sh"), "utf8"), /^launcher_preflight$/m, "bin/tui.sh must call the shared preflight with no arguments (#357: the store owns the names)");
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
  assert.match(readFileSync(LIB, "utf8"), /neither an env-var reference nor the keyless sentinel/, "the shape refusal's wording lives ONLY in the module (#126)");
});

test("live bin/afk.sh stays byte-identical to the rendered template (lockstep)", () => {
  const root = resolve(import.meta.dirname, "..");
  const modelsFiles = renderableModelsFiles(root);
  assert.ok(modelsFiles.length > 0, "no models.json to render from — the committed fixture must exist");
  const driver = [
    "set -euo pipefail",
    `cd ${JSON.stringify(root)}`,
    "source bin/lib/render.sh",
    "source bin/lib/sentences.sh",
    "source bin/lib/providerkeys.sh",
    `for m in ${modelsFiles.map((m) => JSON.stringify(m)).join(" ")}; do`,
    '  pk_parse "$m"',
    '  [[ -z "$PK_REFUSAL_TEXT" && -n "$PK_REQUIRED_LIST" ]] || { echo "$m is not provisionable: $PK_REFUSAL_TEXT" >&2; exit 1; }',
    '  render_template bin/afk.sh.rendered bin/lib/tpl/afk.sh.tpl "${SENTENCE_ARGS[@]}"',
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


test("#219/#357: env_require_launch_credential reads the store's forwards.env when the store is live", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-lcred-"));
  try {
    const fwd = join(dir, "forwards.env");
    writeFileSync(fwd, "TAILSCALE_AUTHKEY=tskey-auth-sandbox-realvalue\n");
    chmodSync(fwd, 0o600);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: {} }));
    const r = spawnSync("bash", ["-c", `cd "${resolve(import.meta.dirname, "..")}" || exit 8\nsource "$LAUNCHERLIB" || exit 9\nRPI_PROXY_STORE_DIR="$1" env_require_launch_credential "${join(dir, "nope.env")}" TAILSCALE_AUTHKEY`, "run", dir], {
      encoding: "utf8", env: { ...process.env, LAUNCHERLIB, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#219/#357: env_require_launch_credential falls back to the .env demand only when no store is live (legacy input)", () => {
  withEnvFile("GH_TOKEN=ghp_valid\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-lcred-"));
    try {
      const r = spawnSync("bash", ["-c", `cd "${resolve(import.meta.dirname, "..")}" || exit 8\nsource "$LAUNCHERLIB" || exit 9\nRPI_PROXY_STORE_DIR="$1" env_require_launch_credential "$2" TAILSCALE_AUTHKEY`, "run", dir, f], {
        encoding: "utf8", env: { ...process.env, LAUNCHERLIB, LIB },
      });
      assert.equal(r.status, 1, "no store + no .env value must refuse");
      assert.match(r.stderr, /TAILSCALE_AUTHKEY is missing from/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#219/#357: launcher-scoped by construction — tui requires TAILSCALE_AUTHKEY via the store-aware gate, afk never names it", () => {
  const tuiTpl = readFileSync(TPL_TUI, "utf8");
  const tuiLive = readFileSync(resolve(import.meta.dirname, "..", "bin", "tui.sh"), "utf8");
  const afkTpl = readFileSync(TPL_AFK, "utf8");
  const afkLive = readFileSync(AFK, "utf8");
  for (const [name, src] of [["tui.sh.tpl", tuiTpl], ["bin/tui.sh", tuiLive]]) {
    assert.match(src, /env_require_launch_credential "\$ENVF" TAILSCALE_AUTHKEY/, `${name} must declare the launcher-scoped credential (store-supplied forwards.env value since #357; the .env fallback covers a legacy file)`);
    assert.ok(!src.includes("env_require_launcher_keys"), `${name} must not use the deleted legacy-only launcher gate (#357)`);
  }
  for (const [name, src] of [["afk.sh.tpl", afkTpl], ["bin/afk.sh", afkLive]]) {
    assert.ok(!src.includes("TAILSCALE_AUTHKEY"),
      `${name} must not name the tui-scoped key at all (#357: FORWARD_EXCLUDE is gone; the runner's planEnv exclude owns the afk boundary)`);
    for (const gate of ["env_require_launcher_keys", "env_require_launch_credential", "env_require_forward", "env_require_key"]) {
      assert.ok(!src.includes(gate), `${name} must not call ${gate} — the credential requirement lives in launcher_preflight`);
    }
  }
});

test("#337: env_check_forward_names passes when every empty .env name is supplied by the store", () => {
  withEnvFile("GREENPT_API_KEY=legacy-valued-line-unchanged\nGH_TOKEN=\n", (f) => {
    chmodSync(f, 0o600);
    copyFileSync(FORWARDS_MJS, join(f, "..", "forwards.mjs"));
    copyFileSync(resolve(import.meta.dirname, "..", ".sandcastle", "proxylifecycle.mjs"), join(f, "..", "proxylifecycle.mjs"));
    const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
    const fwd = join(dir, "forwards.env");
    writeFileSync(fwd, "GH_TOKEN=gho_test_value\n");
    chmodSync(fwd, 0o600);
    try {
      const r = runLib(`env_check_forward_names "${f}" "${fwd}"`);
      assert.equal(r.status, 0, r.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#337: env_check_forward_names refuses a declared-but-unsupplied name and names both supply paths", () => {
  withEnvFile("GH_TOKEN=\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
    const fwd = join(dir, "forwards.env");
    writeFileSync(fwd, "SOMETHING_ELSE=x\n");
    chmodSync(fwd, 0o600);
    try {
      const r = runLib(`env_check_forward_names "${f}" "${fwd}"`);
      assert.equal(r.status, 1, "unsupplied name must refuse");
      assert.match(r.stderr, /GH_TOKEN/);
      assert.match(r.stderr, new RegExp(fwd.replace(/\./g, "\\.")), "the store forward list is named");
      assert.match(r.stderr, new RegExp(f.replace(/\./g, "\\.")), "the .env file is named");
      assert.match(r.stderr, /ERROR: /, "the module owns the refusal rendering");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#337: env_check_forward_names refuses an empty value in the forward list itself", () => {
  withEnvFile("GH_TOKEN=\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
    const fwd = join(dir, "forwards.env");
    writeFileSync(fwd, "GH_TOKEN=\n");
    chmodSync(fwd, 0o600);
    try {
      const r = runLib(`env_check_forward_names "${f}" "${fwd}"`);
      assert.equal(r.status, 1, "empty store value is not a supply path");
      assert.match(r.stderr, /GH_TOKEN/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#337: env_check_forward_names refuses when no forward list exists at all", () => {
  withEnvFile("GH_TOKEN=\n", (f) => {
    chmodSync(f, 0o600);
    const r = runLib(`env_check_forward_names "${f}" "${join(tmpdir(), "envcheck-fwd-none", "forwards.env")}"`);
    assert.equal(r.status, 1, "declared name with no store file must refuse");
    assert.match(r.stderr, /GH_TOKEN/);
    assert.match(r.stderr, /forwards\.env/);
  });
});

test("#337: env_check_forward_names skips excluded names (afk never carries TAILSCALE, #219 D5)", () => {
  withEnvFile("GH_TOKEN=\nTAILSCALE_AUTHKEY=\n", (f) => {
    chmodSync(f, 0o600);
    copyFileSync(FORWARDS_MJS, join(f, "..", "forwards.mjs"));
    copyFileSync(resolve(import.meta.dirname, "..", ".sandcastle", "proxylifecycle.mjs"), join(f, "..", "proxylifecycle.mjs"));
    const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
    const fwd = join(dir, "forwards.env");
    writeFileSync(fwd, "GH_TOKEN=gho_test_value\n");
    chmodSync(fwd, 0o600);
    try {
      const r = runLib(`env_check_forward_names "${f}" "${fwd}" TAILSCALE_AUTHKEY`);
      assert.equal(r.status, 0, r.stderr);
      const r2 = runLib(`env_check_forward_names "${f}" "${fwd}"`);
      assert.equal(r2.status, 1, "without the exclusion the empty TAILSCALE name still refuses");
      assert.match(r2.stderr, /TAILSCALE_AUTHKEY/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#337: env_check_forward_names treats quoted-empty and whitespace-only as empty", () => {
  withEnvFile('GH_TOKEN=""\nTAILSCALE_AUTHKEY=\'\'\nSOME_NAME=   \n', (f) => {
    chmodSync(f, 0o600);
    const r = runLib(`env_check_forward_names "${f}" "${join(tmpdir(), "envcheck-fwd-none2", "forwards.env")}"`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /GH_TOKEN/);
    assert.match(r.stderr, /TAILSCALE_AUTHKEY/);
    assert.match(r.stderr, /SOME_NAME/);
  });
});

test("#337: env_require_forward requires the launcher credential from the store list", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
  const fwd = join(dir, "forwards.env");
  writeFileSync(fwd, "GH_TOKEN=gho_test_value\n");
  chmodSync(fwd, 0o600);
  try {
    const ok = runLib(`env_require_forward "${fwd}" GH_TOKEN`);
    assert.equal(ok.status, 0, ok.stderr);
    const no = runLib(`env_require_forward "${fwd}" TAILSCALE_AUTHKEY`);
    assert.equal(no.status, 1, "missing required forward refuses");
    assert.match(no.stderr, /TAILSCALE_AUTHKEY/);
    assert.match(no.stderr, /forwards\.env/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#337: env_require_forward refuses a loose forward list (0600 posture)", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
  const fwd = join(dir, "forwards.env");
  writeFileSync(fwd, "GH_TOKEN=gho_test_value\n");
  chmodSync(fwd, 0o644);
  try {
    const r = runLib(`env_require_forward "${fwd}" GH_TOKEN`);
    assert.equal(r.status, 1, "loose store file must refuse");
    assert.match(r.stderr, /not 0600/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#334: env_refuse_proxy_provider_env_entries passes a clean .env with a sentinel-shaped models file", () => {
  withEnvFile("GH_TOKEN=gho_test_value\nTRACKER_BLOCK=keep\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY KAPITSA_API_KEY`);
      assert.equal(r.status, 0, r.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries refuses a valued provider line and never echoes the value", () => {
  const SECRET = "sk-test-DO-NOT-ECHO-9f3a2b";
  withEnvFile(`GREENPT_API_KEY=${SECRET}\nGH_TOKEN=gho_test_value\n`, (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY KAPITSA_API_KEY`);
      assert.equal(r.status, 1, "a valued provider line must refuse in proxy mode");
      assert.match(r.stderr, /GREENPT_API_KEY/);
      assert.match(r.stderr, /docker run -e/, "the carrier is named");
      assert.match(r.stderr, /migrate-proxy-stage1\.sh/, "the remedy is named");
      assert.ok(!r.stderr.includes(SECRET) && !r.stdout.includes(SECRET), "the refusal must never echo the key value");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#343: env_refuse_proxy_provider_forward_entries refuses a provider name in forwards.env and never echoes its value", () => {
  const SECRET = "sk-forward-DO-NOT-ECHO-4c7d01";
  const dir = mkdtempSync(join(tmpdir(), "envcheck-343-"));
  const fwd = join(dir, "forwards.env");
  writeFileSync(fwd, `GH_TOKEN=gho_ok\nGREENPT_API_KEY=${SECRET}\n`);
  chmodSync(fwd, 0o600);
  try {
    const r = runLib(`env_refuse_proxy_provider_forward_entries "${fwd}" GREENPT_API_KEY KAPITSA_API_KEY`);
    assert.equal(r.status, 1, "a provider name in the forward list must refuse the launch");
    assert.match(r.stderr, /GREENPT_API_KEY/);
    assert.match(r.stderr, /forwards\.env/, "the offending file is named");
    assert.match(r.stderr, /provider-keys\.env/, "the only legitimate supply path is named");
    assert.ok(!r.stderr.includes(SECRET) && !r.stdout.includes(SECRET), "the refusal must never echo the key value");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#343: env_refuse_proxy_provider_forward_entries refuses an EMPTY provider line in forwards.env too", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-343-"));
  const fwd = join(dir, "forwards.env");
  writeFileSync(fwd, "GH_TOKEN=gho_ok\nTENSORX_API_KEY=\n");
  chmodSync(fwd, 0o600);
  try {
    const r = runLib(`env_refuse_proxy_provider_forward_entries "${fwd}" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 1, "an empty provider line is still a provider line in the forward list");
    assert.match(r.stderr, /TENSORX_API_KEY/);
    assert.match(r.stderr, /#343/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#343: env_refuse_proxy_provider_forward_entries names every offending provider in one refusal", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-343-"));
  const fwd = join(dir, "forwards.env");
  writeFileSync(fwd, "GREENPT_API_KEY=sk_a\nKAPITSA_API_KEY=sk_b\n");
  chmodSync(fwd, 0o600);
  try {
    const r = runLib(`env_refuse_proxy_provider_forward_entries "${fwd}" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /GREENPT_API_KEY/);
    assert.match(r.stderr, /KAPITSA_API_KEY/);
    assert.match(r.stderr, /2 provider key line/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#343: env_refuse_proxy_provider_forward_entries passes the stage-1 forward list and a missing file alike", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-343-"));
  const fwd = join(dir, "forwards.env");
  writeFileSync(fwd, "GH_TOKEN=gho_ok\nTAILSCALE_AUTHKEY=tskey_ok\nOBSIDIAN_API_KEY=obs_ok\n");
  chmodSync(fwd, 0o600);
  try {
    const r = runLib(`env_refuse_proxy_provider_forward_entries "${fwd}" GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 0, r.stderr);
    const r2 = runLib(`env_refuse_proxy_provider_forward_entries "${dir}/absent.env" GREENPT_API_KEY`);
    assert.equal(r2.status, 0, r2.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#334: env_refuse_proxy_provider_env_entries refuses an EMPTY provider line as the ambient channel", () => {
  withEnvFile("KAPITSA_API_KEY=\nGH_TOKEN=gho_test_value\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY KAPITSA_API_KEY`);
      assert.equal(r.status, 1, "an empty declaration re-opens the ambient channel and must refuse");
      assert.match(r.stderr, /KAPITSA_API_KEY/);
      assert.match(r.stderr, /ambient host shell env/, "the #334 channel is named");
      assert.match(r.stderr, /#334/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries refuses the keyless sentinel itself in .env (no flow may park it there)", () => {
  withEnvFile("GREENPT_API_KEY=no key required\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "a sentinel-valued provider line is still a provider line in .env");
      assert.match(r.stderr, /GREENPT_API_KEY/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries names the half-migrated remedy when models.json still declares refs", () => {
  withEnvFile("GREENPT_API_KEY=sk-still-legacy\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /half-done/);
      assert.match(r.stderr, /migrate-proxy-stage1\.sh/, "the migrate remedy wins while models.json still declares refs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries refuses refs-models + store + clean .env (re-provision reverted the proxy shape)", () => {
  withEnvFile("GH_TOKEN=gho_test_value\n", (f) => {
    chmodSync(f, 0o600);
    const dir = mkdtempSync(join(tmpdir(), "envcheck-334-"));
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "https://api.eu.greenpt.ai/v1", apiKey: "${GREENPT_API_KEY}", models: [] } } }));
    try {
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "store live + direct-upstream models is an incoherent launch");
      assert.match(r.stderr, /direct upstreams/);
      assert.match(r.stderr, /migrate-proxy-stage1\.sh/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("#334: env_refuse_proxy_provider_env_entries passes clean .env when the models file is missing (undetermined shape)", () => {
  withEnvFile("GH_TOKEN=gho_test_value\n", (f) => {
    chmodSync(f, 0o600);
    const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${join(tmpdir(), "envcheck-334-none", "models.json")}" GREENPT_API_KEY`);
    assert.equal(r.status, 0, r.stderr);
  });
});

const PARSER_SHAPES_334 = [
  { label: "leading spaces", content: "  GREENPT_API_KEY=\n", expect: "ambient" },
  { label: "leading tab", content: "\tGREENPT_API_KEY=\n", expect: "ambient" },
  { label: "space before =", content: "GREENPT_API_KEY =\n", expect: "ambient" },
  { label: "whitespace-only value", content: "GREENPT_API_KEY=   \n", expect: "ambient" },
  { label: "double-quoted empty", content: 'GREENPT_API_KEY=""\n', expect: "ambient" },
  { label: "single-quoted empty", content: "GREENPT_API_KEY=''\n", expect: "ambient" },
  { label: "CRLF empty line", content: "GREENPT_API_KEY=\r\n", expect: "ambient" },
  { label: "duplicate lines, last wins (valued then empty)", content: "GREENPT_API_KEY=sk-FAKE-first\nGREENPT_API_KEY=\n", expect: "ambient" },
  { label: "CRLF valued", content: "GREENPT_API_KEY=sk-FAKE-valued\r\n", expect: "valued" },
  { label: "padded value", content: "GREENPT_API_KEY=  sk-FAKE-valued  \n", expect: "valued" },
  { label: "quoted value", content: 'GREENPT_API_KEY="sk-FAKE-valued"\n', expect: "valued" },
  { label: "duplicate lines, last wins (empty then valued)", content: "GREENPT_API_KEY=\nGREENPT_API_KEY=sk-FAKE-valued\n", expect: "valued" },
  { label: "value containing =", content: "GREENPT_API_KEY=sk-FAKE-valued==suffix\n", expect: "valued" },
  { label: "escaped double-quoted value", content: 'GREENPT_API_KEY="\\n"\n', expect: "valued" },
  { label: "export prefix is NOT a declaration (the runner's key would be literally 'export GREENPT_API_KEY')", content: "export GREENPT_API_KEY=sk-FAKE-x\n", expect: "pass" },
  { label: "comment lines are skipped", content: "# GREENPT_API_KEY=sk-FAKE-x\n", expect: "pass" },
  { label: "different name sharing the prefix", content: "GREENPT_API_KEY_FALLBACK=sk-FAKE-x\n", expect: "pass" },
  { label: "line without = is skipped", content: "GREENPT_API_KEY without equals\n", expect: "pass" },
];

function makeProxyRefuser(dir) {
  const modelsPath = join(dir, "models.json");
  writeFileSync(modelsPath, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
  return (content) => {
    const f = join(dir, ".env");
    writeFileSync(f, content);
    chmodSync(f, 0o600);
    const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${modelsPath}" GREENPT_API_KEY KAPITSA_API_KEY`);
    rmSync(f, { force: true });
    return r;
  };
}

function shellVerdict334(r) {
  if (r.status === 0) return "pass";
  if (/ambient host shell env/.test(r.stderr)) return "ambient";
  if (/valued:/.test(r.stderr)) return "valued";
  return `unknown refusal shape: ${r.stderr.slice(0, 120)}`;
}

test("#334: the refusal matcher mirrors the runner's parseEnvFile semantics (whitespace, CRLF, quotes, last-wins), and only those", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-334-shapes-"));
  const refuser = makeProxyRefuser(dir);
  try {
    for (const { label, content, expect } of PARSER_SHAPES_334) {
      const r = refuser(content);
      assert.equal(shellVerdict334(r), expect, `must ${expect === "pass" ? "pass" : `refuse as ${expect}`}: ${label} — got: ${r.stderr.slice(0, 160)}`);
      assert.ok(!r.stderr.includes("sk-FAKE"), `${label}: no value echoed`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#334: semantic cross-pin — the shell matcher's verdict equals the INSTALLED parseEnvFile's verdict on every shape", async () => {
  const distPath = resolve(import.meta.dirname, "..", "node_modules", "@ai-hero", "sandcastle", "dist", "index.js");
  const dist = readFileSync(distPath, "utf8");
  const m = dist.match(/var parseEnvFile = \(filePath\) => Effect_exports\.gen\(function\* \(\) \{([\s\S]*?)\n\}\);/);
  assert.ok(m, "parseEnvFile source not found in the installed dist — re-derive this cross-pin against the new source (the textual canary alone cannot catch a semantics change)");
  const body = m[1]
    .replace(/^\s*const fs = yield\* FileSystem_exports\.FileSystem;\s*$/m, "")
    .replace(/const content = yield\* fs\.readFileString\(filePath\)\.pipe\(Effect_exports\.catchAll\(\(\) => Effect_exports\.succeed\(null\)\)\);/, "const content = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;");
  assert.ok(body.includes("existsSync(filePath)"), "the Effect-to-fs adaptation did not apply — the dist shape changed; re-derive the cross-pin");
  const adapted = new Function("existsSync", "readFileSync", `"use strict";\nreturn async function* (filePath) {${body}};`)(existsSync, readFileSync);
  const runGen = async (gen) => {
    let r = await gen.next();
    while (!r.done) r = await gen.next();
    return r.value;
  };
  const dir = mkdtempSync(join(tmpdir(), "envcheck-334-crosspin-"));
  const refuser = makeProxyRefuser(dir);
  const shapeFiles = PARSER_SHAPES_334.map((s, i) => join(dir, `shape-${i}.env`));
  const writer = ["set -euo pipefail"];
  for (const [i, { content }] of PARSER_SHAPES_334.entries()) {
    if (content === null) writer.push(`rm -f ${JSON.stringify(shapeFiles[i])}`);
    else writer.push(`cat > ${JSON.stringify(shapeFiles[i])} <<'SHAPE_EOF_${i}'\n${content}SHAPE_EOF_${i}\n`);
  }
  const wr = spawnSync("bash", ["-c", writer.join("\n"), "shapes"], { encoding: "utf8" });
  assert.equal(wr.status, 0, wr.stderr);
  try {
    for (const [i, { label, content, expect }] of PARSER_SHAPES_334.entries()) {
      const vars = await runGen(adapted(shapeFiles[i]));
      const distClass = !("GREENPT_API_KEY" in vars) ? "pass" : (vars.GREENPT_API_KEY === "" ? "ambient" : "valued");
      assert.equal(distClass, expect, `the installed parser itself must classify ${label} as ${expect} — the shape list's expectation drifted from the real parser`);
      const shell = shellVerdict334(refuser(content));
      assert.equal(shell, distClass, `shell matcher and installed parser disagree on: ${label} (shell: ${shell}, parser: ${distClass}) — the refusal's 'any line a runner-style parse declares' premise is broken`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#334/#357: the provider sweep keeps the runner-parse semantics (whitespace/quote shapes refuse) — the names come from the store", () => {
  const SECRET = "FAKE-legacy-SHAPE-4c7d";
  const dir = mkdtempSync(join(tmpdir(), "envcheck-334-shapes2-"));
  try {
    const models = join(dir, "models.json");
    writeFileSync(models, JSON.stringify({ providers: { greenpt: { baseUrl: "http://llmproxy:8081/v1", apiKey: "no key required", models: [] } } }));
    withEnvFile(`  GREENPT_API_KEY=${SECRET}\n`, (f) => {
      chmodSync(f, 0o600);
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "leading spaces: must refuse");
      assert.match(r.stderr, /GREENPT_API_KEY/, "leading spaces: the name is named");
      assert.ok(!r.stderr.includes(SECRET), "leading spaces: the value is never echoed");
    });
    withEnvFile(`GREENPT_API_KEY = ${SECRET}\n`, (f) => {
      chmodSync(f, 0o600);
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "space before =: must refuse");
      assert.match(r.stderr, /GREENPT_API_KEY/, "space before =: the name is named");
      assert.ok(!r.stderr.includes(SECRET), "space before =: the value is never echoed");
    });
    withEnvFile(`GREENPT_API_KEY=${SECRET}\r\n`, (f) => {
      chmodSync(f, 0o600);
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 1, "CRLF: must refuse");
      assert.match(r.stderr, /GREENPT_API_KEY/, "CRLF: the name is named");
      assert.ok(!r.stderr.includes(SECRET), "CRLF: the value is never echoed");
    });
    withEnvFile(`export GREENPT_API_KEY=${SECRET}\n`, (f) => {
      chmodSync(f, 0o600);
      const r = runLib(`env_refuse_proxy_provider_env_entries "${f}" "${models}" GREENPT_API_KEY`);
      assert.equal(r.status, 0, r.stderr, "an export-prefixed line is not a runner declaration — no refusal");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#334: env_forward_empty_names reports runner-declared empty names only (parser semantics)", () => {
  withEnvFile("  GREENPT_API_KEY=\n", (f) => {
    const r = runLib(`env_forward_empty_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "GREENPT_API_KEY");
  });
  withEnvFile("KAPITSA_API_KEY = \n", (f) => {
    const r = runLib(`env_forward_empty_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "KAPITSA_API_KEY");
  });
  withEnvFile("GREENPT_API_KEY=\r\n", (f) => {
    const r = runLib(`env_forward_empty_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "GREENPT_API_KEY");
  });
  withEnvFile("export GREENPT_API_KEY=\n# GREENPT_API_KEY=\nGREENPT_API_KEY=  valued  \n", (f) => {
    const r = runLib(`env_forward_empty_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "", "export-prefixed, commented, and valued lines are not empty declarations");
  });
});

test("#334: canary — the runner's resolveEnv ambient fallback shape is still the installed one (documented, not patched)", () => {
  const distPath = resolve(import.meta.dirname, "..", "node_modules", "@ai-hero", "sandcastle", "dist", "index.js");
  assert.ok(existsSync(distPath), "@ai-hero/sandcastle dist not found — locate the new env construction before trusting the #334 ambient-fallback premises");
  const dist = readFileSync(distPath, "utf8");
  const i = dist.indexOf("var resolveEnv");
  assert.ok(i > -1, "resolveEnv not found in the installed dist — if it was renamed or moved, re-verify the refusal's empty-line premise and the smoke's approximation posture against the new code");
  const body = dist.slice(i, i + 2000);
  assert.match(body, /parseEnvFile\(/, "resolveEnv must still read the parsed .env file");
  assert.match(body, /Object\.keys\(sandcastleEnv\)/, "resolveEnv must still iterate DECLARED keys only — the any-line refusal's premise");
  assert.match(body, /\|\|\s*process\.env\[/, "the ambient fallback (sandcastleEnv[key] || process.env[key]) is the #334 carrier — if this shape changed, the empty-line refusal may over- or under-refuse; re-verify");
});

test("#334 run-4: env_proxy_store_live and env_proxy_store_has_keys honor RPI_PROXY_STORE_DIR and require non-empty values", () => {
  const r = runLib('env_proxy_store_dir');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), join(process.env.HOME ?? "", ".sandcastle-secrets"), "the default store path is $HOME/.sandcastle-secrets (launcher-consistent trigger)");
  withProxyFixture(({ home }) => {
    const rLive = spawnSync("bash", ["-c", `source "$LIB" || exit 9; env_proxy_store_live`, "run"], {
      encoding: "utf8", env: { ...process.env, LIB, RPI_PROXY_STORE_DIR: join(home, ".sandcastle-secrets") },
    });
    assert.equal(rLive.status, 0, "providers.json present → the store is live");
    const rHas = spawnSync("bash", ["-c", `source "$LIB" || exit 9; env_proxy_store_has_keys GREENPT_API_KEY KAPITSA_API_KEY`, "run"], {
      encoding: "utf8", env: { ...process.env, LIB, RPI_PROXY_STORE_DIR: join(home, ".sandcastle-secrets") },
    });
    assert.equal(rHas.status, 1, "a missing named key fails (KAPITSA_API_KEY is not in the store)");
    const rEmpty = spawnSync("bash", ["-c", `source "$LIB" || exit 9; env_proxy_store_has_keys GREENPT_API_KEY`, "run"], {
      encoding: "utf8", env: { ...process.env, LIB, HOME: home, RPI_PROXY_STORE_DIR: "" },
    });
    assert.equal(rEmpty.status, 0, "RPI_PROXY_STORE_DIR='' falls back to the default path (store live there)");
  });
  const dir = mkdtempSync(join(tmpdir(), "empty-store-"));
  try {
    const rNone = spawnSync("bash", ["-c", `source "$LIB" || exit 9; env_proxy_store_live`, "run"], {
      encoding: "utf8", env: { ...process.env, LIB, RPI_PROXY_STORE_DIR: dir },
    });
    assert.equal(rNone.status, 1, "no providers.json → not live (the legacy path owns the gate)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#334 run-4: phase_key_gate passes in proxy mode — store valid + keys present, provider .env demand skipped, forwards GH_TOKEN required", () => {
  withProxyFixture(({ repo, envf, staged, home }) => {
    const before = readFileSync(staged, "utf8");
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `phase_key_gate refused in proxy mode: ${r.stderr}`);
    assert.match(r.stdout, /proxy mode \(ADR-0020\): provider values live in the store/, "the proxy-mode info line names the store ownership (reprovision 4/4 greps it)");
    assert.ok(!r.stdout.includes("provider key(s) missing"), "the .env provider-key demand must not fire in proxy mode");
    assert.equal(readFileSync(staged, "utf8"), before, "the key gate never writes");
    assert.ok(readFileSync(envf, "utf8").includes("GH_TOKEN="), ".env untouched");
  });
});

test("#334 run-4: phase_key_gate dies in proxy mode when the store lacks a key — names the store path + the migrate remedy", () => {
  withProxyFixture(({ repo, home }) => {
    const r = spawnSync("bash", ["-c", [
      KEYGATE_PRELUDE,
      `source ${JSON.stringify(KEYGATE)} || exit 9`,
      `REPO=${JSON.stringify(repo)}`,
      "MODEL=greenpt/glm-test",
      "MODEL_EXPLICIT=1",
      "THINKING=medium",
      "phase_key_gate",
    ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, HOME: home } });
    assert.equal(r.status, 0, r.stderr);
  });
  withProxyFixture(({ repo, home, staged }) => {
    const before = readFileSync(staged, "utf8");
    const r = spawnSync("bash", ["-c", [
      KEYGATE_PRELUDE,
      `source ${JSON.stringify(KEYGATE)} || exit 9`,
      `REPO=${JSON.stringify(repo)}`,
      "MODEL=greenpt/glm-test",
      "MODEL_EXPLICIT=1",
      "THINKING=medium",
      `printf '' > ${JSON.stringify(join(home, ".sandcastle-secrets", "provider-keys.env"))}`,
      "phase_key_gate",
    ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, HOME: home } });
    assert.equal(r.status, 1, "an empty provider-keys.env must die");
    assert.match(r.stderr, /credential-proxy store at .* is missing one or more provider keys \(GREENPT_API_KEY\)/, "the die names the store path and the missing key");
    assert.match(r.stderr, /paste the missing key\(s\) into .*provider-keys\.env as KEY=value unquoted/, "the die names the honest remedy (the store file is the user's 0600 file; migrate cannot restore a lost key)");
    assert.ok(!r.stderr.includes("sk-store-e2e"), "the store value is never echoed");
    assert.equal(readFileSync(staged, "utf8"), before, "the key gate never writes");
  });
});

test("#334 run-4: phase_key_gate's proxy branch runs the D1 refusal — a pasted provider line in .env dies at install time, closing the contradiction", () => {
  withProxyFixture(({ repo, envf, home }) => {
    writeFileSync(envf, "GH_TOKEN=github_pat_e2e\nGREENPT_API_KEY=sk-pasted\n");
    chmodSync(envf, 0o600);
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 1, "a pasted provider key line must be refused at install time");
    assert.match(r.stderr, /credential-proxy gate: .*provider key line/, "the D1 refusal fires from the installer's proxy branch");
    assert.ok(!r.stderr.includes("sk-pasted"), "the pasted value is never echoed");
  });
});

test("#334 run-4: phase_key_gate's proxy branch requires forwards.env GH_TOKEN — the installer is a superset of the launcher", () => {
  withProxyFixture(
    ({ repo, home }) => {
      const r = spawnSync("bash", ["-c", [
        `source ${JSON.stringify(KEYGATE)} || exit 9`,
        `REPO=${JSON.stringify(repo)}`,
        "MODEL=greenpt/glm-test",
        "MODEL_EXPLICIT=1",
        "THINKING=medium",
        `rm -f ${JSON.stringify(join(home, ".sandcastle-secrets", "forwards.env"))}`,
        "phase_key_gate",
      ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, HOME: home } });
      assert.equal(r.status, 1, "forwards.env GH_TOKEN missing must die at install time");
      assert.match(r.stderr, /forwards\.env/, "the die names forwards.env");
    },
    { forwards: null },
  );
});

test("#334/#357: phase_key_gate warns-and-continues when no store is live — provisioning ships, launching does not", () => {
  withProxyFixture(({ repo, home, staged, envf }) => {
    rmSync(join(home, ".sandcastle-secrets"), { recursive: true, force: true });
    const before = readFileSync(staged, "utf8");
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `the key gate must not refuse a store-absent host (fail-open provision): ${r.stderr}`);
    assert.match(r.stdout, /no credential-proxy store at .* — the store is the one credential source \(ADR-0020\); provisioning continues, launching does not\./);
    assert.match(r.stdout, /bin\/bootstrap-store\.sh/, "the fresh-host remedy is named");
    assert.match(r.stdout, /bin\/migrate-proxy-stage1\.sh/, "the legacy-.env remedy is named");
    assert.match(r.stdout, /bin\/tui\.sh \/ bin\/afk\.sh refuse to launch until it is live/, "the fail-closed launch boundary is named");
    assert.match(r.stdout, /key check OK: the credential-proxy store holds the credentials/, "the closing line prints on the store-absent path too");
    assert.equal(readFileSync(staged, "utf8"), before, "the key gate never writes models.json");
    assert.ok(!existsSync(join(repo, ".sandcastle", ".env.example")), "#357: no .env.example is written");
  });
});

test("#334 run-4: phase_models_file preserves a proxy-shaped models.json when the store is live — the migration owns the file", () => {
  withProxyFixture(({ repo, staged, home }) => {
    const before = readFileSync(staged, "utf8");
    const r = spawnSync("bash", ["-c", [
      KEYGATE_PRELUDE,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "modelsfile.sh"))} || exit 9`,
      `REPO=${JSON.stringify(repo)}`,
      `MODELS_SRC=${JSON.stringify(join(home, ".pi", "agent", "models.json"))}`,
      "cd \"$REPO\" || exit 9",
      "phase_models_file",
    ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: join(home, ".sandcastle-secrets") } });
    assert.equal(r.status, 0, `phase_models_file failed: ${r.stderr}`);
    assert.match(r.stdout, /preserved — the credential-proxy store is live/, "the preserve line is named (reprovision 4/4 greps it)");
    assert.equal(readFileSync(staged, "utf8"), before, "the staged proxy-shaped models.json is byte-identical — the migration is not undone");
    assert.ok(!existsSync(join(repo, ".sandcastle", "models.json.new")), "no pending copy is left behind");
  });
});

test("#334 run-4: phase_models_file still writes when no store is live — the legacy copy-all path stands", () => {
  withProxyFixture(({ repo, staged, home }) => {
    const r = spawnSync("bash", ["-c", [
      KEYGATE_PRELUDE,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "bin", "lib", "modelsfile.sh"))} || exit 9`,
      `REPO=${JSON.stringify(repo)}`,
      `MODELS_SRC=${JSON.stringify(join(home, ".pi", "agent", "models.json"))}`,
      "cd \"$REPO\" || exit 9",
      "phase_models_file",
    ].join("\n"), "run"], { encoding: "utf8", env: { ...process.env, RPI_PROXY_STORE_DIR: join(home, "nowhere") } });
    assert.equal(r.status, 0, `phase_models_file failed: ${r.stderr}`);
    assert.match(readFileSync(staged, "utf8"), /api\.greenpt\.invalid/, "the legacy path copies the host set (translated)");
    assert.match(readFileSync(staged, "utf8"), /host\.docker\.internal|api\.greenpt\.invalid/, "translation ran or the URL passed through");
  });
});

test("#334/#357 structural pins — the store branch is the only gate; modelsfile preserves; reprovision hands the store over", () => {
  const keygate = readFileSync(KEYGATE, "utf8");
  const live = keygate.indexOf("if env_proxy_store_live;");
  const branchElse = keygate.indexOf("\nelse", live);
  const storeGate = keygate.indexOf("env_proxy_store_has_keys $PK_REQUIRED_LIST");
  const fwd = keygate.indexOf('env_require_forward "$PROXY_STORE_DIR/forwards.env" GH_TOKEN');
  const refuse = keygate.indexOf("env_refuse_proxy_provider_env_entries");
  const helper = keygate.indexOf("kg_proxy_gate_checks() {");
  const helperEnd = keygate.indexOf("\n}", helper);
  assert.ok(live > -1, "the store-presence branch is missing from phase_key_gate");
  assert.ok(helper > -1 && helper < live, "the store-live checks live in kg_proxy_gate_checks, defined before the phase that branches to it");
  assert.ok(branchElse > live && keygate.slice(live, branchElse).includes("kg_proxy_gate_checks"), "the store-live branch CALLS kg_proxy_gate_checks — the helper is wired in, not dead code beside it");
  assert.ok(keygate.slice(branchElse).includes("provisioning continues, launching does not"), "the else branch is the warn-and-continue posture (#357)");
  assert.ok(storeGate > helper && storeGate < helperEnd, "the provider keys gate against the store's provider-keys.env inside the helper (#357)");
  assert.ok(refuse > helper && refuse < helperEnd, "the D1 refusal fires inside the helper's body (a pasted provider line dies at install time)");
  assert.ok(fwd > helper && fwd < helperEnd, "forwards.env GH_TOKEN is required inside the helper's body (the installer is a superset of the launcher)");
  assert.ok(!keygate.includes("PROXY_GATE_STORE"), "the key-gate local reuses the launcherlib store-var name (the refusal census waives $PROXY_STORE_DIR as runtime state)");
  assert.ok(!keygate.includes(".env.example"), "#357: the key-gate phase never writes a credential template");
  const modelsfile = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "modelsfile.sh"), "utf8");
  assert.match(modelsfile, /if env_proxy_store_live; then/, "phase_models_file branches on the same store-presence trigger");
  assert.match(modelsfile, /preserved — the credential-proxy store is live/, "the preserve line is pinned (reprovision 4/4 greps it)");
  const reprovision = readFileSync(resolve(import.meta.dirname, "..", "test", "e2e", "reprovision.sh"), "utf8");
  assert.match(reprovision, /E2E_PROXY_STORE_DIR is empty/, "the reprovision scenario fail-fasts without the store handoff");
  assert.match(reprovision, /RPI_PROXY_STORE_DIR="\$E2E_PROXY_STORE_DIR" bash "\$INSTALLER"/, "the installer re-run receives the store");
  assert.match(reprovision, /launcher_preflight \|\| exit 1/, "the 4/4 matrix is the no-arg launcher_preflight (#357: the store derives the names)");
  assert.match(reprovision, /\.env\.example exists after re-provisioning/, "#357: the scenario asserts the installer never writes .env.example");
  assert.match(reprovision, /proxy mode \(ADR-0020\): provider values live in the store/, "5/6 asserts it passed in proxy mode, not by legacy fall-through");
  const smoke = readFileSync(resolve(import.meta.dirname, "..", "test", "e2e", "smoke.sh"), "utf8");
  assert.match(smoke, /E2E_PROXY_STORE_DIR="\$WORK\/store"/, "the smoke hands the 3b store to 5/6");
  assert.match(smoke, /bin\/bootstrap-store\.sh/, "#357: the smoke pins the store-absent refusal naming the fresh-host remedy");
});

test("#337 stage 2: the forward gates never read the .env value — the valued-line gate owns the both-copies refusal", () => {
  withProxyFixture(({ home, envf }) => {
    const fwd = join(home, ".sandcastle-secrets", "forwards.env");
    const r1 = runLib(`env_require_forward "${fwd}" GH_TOKEN`);
    assert.equal(r1.status, 0, `the proxy-branch forward demand must pass with both copies non-empty: ${r1.stderr}`);
    const r2 = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r2.status, 0, `a valued .env GH_TOKEN is not a name-only declaration — no forward supply needed beyond the demand gate: ${r2.stderr}`);
  });
});

test("#337/#357: env_require_forward's missing-list die names the store and bin/bootstrap-store.sh (the both-copies sentence is retired)", () => {
  withProxyFixture(({ home, envf }) => {
    const fwd = join(home, ".sandcastle-secrets", "forwards.env");
    assert.ok(!existsSync(fwd), "the forwards:null fixture means no forward list exists");
    const r = runLib(`env_require_forward "${fwd}" GH_TOKEN`);
    assert.equal(r.status, 1, "a missing forward list must refuse");
    assert.match(r.stderr, /is required for this launch but no forward list exists at .*forwards\.env/);
    assert.match(r.stderr, /run bin\/bootstrap-store\.sh \(it writes the store's forwards\.env, 0600, outside the repo\), then re-run/);
    assert.doesNotMatch(r.stderr, /Stage 1 \(ADR-0020\) keeps the value in both/);
    assert.doesNotMatch(r.stderr, /stage 2 owns removing it from \.env/);
    assert.doesNotMatch(r.stderr, /\.env\.example/);
  }, { forwards: null });
});

test("#337/#357: the key-gate phase has no legacy .env GH_TOKEN demand — the store's forwards.env is the only GH_TOKEN gate", () => {
  const keygate = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "keygate.sh"), "utf8");
  const live = keygate.indexOf("if env_proxy_store_live;");
  const branchElse = keygate.indexOf("\nelse", live);
  const refuse = keygate.indexOf("env_refuse_proxy_provider_env_entries");
  const helperEnd = keygate.indexOf("\n}", keygate.indexOf("kg_proxy_gate_checks() {"));
  assert.ok(live > -1 && branchElse > live, "the proxy branch exists in phase_key_gate");
  assert.ok(refuse > -1 && refuse < helperEnd, "the D1 provider-env refusal is inside kg_proxy_gate_checks (its body is the whole store-live gate)");
  assert.equal((keygate.match(/env_require_key/g) ?? []).length, 0, "#357: no env_require_key demand remains in the key-gate phase");
  assert.equal((keygate.match(/env_require_forward "[^"]*forwards\.env" GH_TOKEN/g) ?? []).length, 1, "the store-side GH_TOKEN demand appears exactly once");
  assert.ok(!keygate.includes("PASTE GH_TOKEN"), "the legacy paste instruction is retired with the .env gate");
  assert.ok(keygate.slice(branchElse).includes("provisioning continues, launching does not"), "the else branch warns-and-continues — the GH_TOKEN demand belongs to the store-live gate only");
});

test("#337 stage 2: phase_key_gate passes in proxy mode with the names-only manifest — the conditioned demand never fires", () => {
  withProxyFixture(({ repo, envf, home, staged }) => {
    const before = readFileSync(staged, "utf8");
    writeFileSync(envf, "GH_TOKEN=\nTAILSCALE_AUTHKEY=\n");
    chmodSync(envf, 0o600);
    const rNameOnly = runKeyGatePhase(repo, home);
    assert.equal(rNameOnly.status, 0, `a names-only manifest must pass the installer in proxy mode: ${rNameOnly.stderr}`);
    assert.match(rNameOnly.stdout, /key check OK/);
    assert.ok(!rNameOnly.stderr.includes("WARNING"), "no stale-copy warning on the de-keyed state");
    writeFileSync(envf, "TAILSCALE_AUTHKEY=\n");
    chmodSync(envf, 0o600);
    const rAbsent = runKeyGatePhase(repo, home);
    assert.equal(rAbsent.status, 0, `an absent GH_TOKEN line must pass in proxy mode — the demand is store-custody-conditioned: ${rAbsent.stderr}`);
    assert.equal(readFileSync(staged, "utf8"), before, "the key gate never writes");
  });
});

test("#337 stage 2: phase_key_gate warns (never refuses) when a stale valued .env GH_TOKEN survives in proxy mode — the launcher owns the refusal", () => {
  withProxyFixture(({ repo, envf, home }) => {
    writeFileSync(envf, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(envf, 0o600);
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `the installer must not refuse the stale both-copies state — the valued-line gate refuses at launch: ${r.stderr}`);
    assert.match(r.stderr, /GH_TOKEN still carries a value in .*\.env/);
    assert.match(r.stderr, /move the value to .*forwards\.env and leave the name-only GH_TOKEN= line/);
    assert.ok(!r.stderr.includes("github_pat_e2e"), "the stale value is never echoed");
  });
});

test("#337/#357: the scope advisory follows custody — the account-wide warn reads the store's forwards.env (the only custody source since #357)", () => {
  withProxyFixture(({ repo, envf, home }) => {
    const storeDir = join(home, ".sandcastle-secrets");
    writeFileSync(join(storeDir, "forwards.env"), `GH_TOKEN=${"gh" + "o_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}\n`);
    chmodSync(join(storeDir, "forwards.env"), 0o600);
    writeFileSync(envf, "GH_TOKEN=\n");
    chmodSync(envf, 0o600);
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `proxy mode must pass the key gate on a supplied forward: ${r.stderr}`);
    assert.match(r.stderr, /ACCOUNT-WIDE/, "the scope advisory survives the de-key — it reads the custody source, not .env");
    assert.match(r.stderr, /paste it into the store's forwards\.env as GH_TOKEN/, "the remedy names the store's forwards.env");
    assert.ok(!r.stderr.includes("A1b2C3d4E5f6"), "the token value is never echoed");
  });
  withProxyFixture(({ repo, envf, home }) => {
    const r = runKeyGatePhase(repo, home);
    assert.equal(r.status, 0, `a no-GH_TOKEN forward on a store-absent host still warns-and-continues: ${r.stderr}`);
    assert.match(r.stdout, /no credential-proxy store at/, "the store-absent posture is reported, not the token");
    assert.ok(!r.stderr.includes("ACCOUNT-WIDE"), "the account-wide advisory never fires without custody to read");
  }, { store: null, env: `GREENPT_API_KEY=skv\nGH_TOKEN=\n` });
});

const FORWARDS_MJS = resolve(import.meta.dirname, "..", ".sandcastle", "forwards.mjs");

function withForwardsFixture(fn, opts = {}) {
  withProxyFixture(({ repo, home, envf }) => {
    copyFileSync(FORWARDS_MJS, join(repo, ".sandcastle", "forwards.mjs"));
    return fn({ repo, home, envf, fwd: join(home, ".sandcastle-secrets", "forwards.env") });
  }, opts);
}

test("#347: the tracked forwards.mjs exports FORWARDABLE_NAMES and the bash extraction reads it exactly — one literal, two readers, atomic drift", () => {
  const src = readFileSync(FORWARDS_MJS, "utf8");
  const m = src.match(/export const FORWARDABLE_NAMES = \[([^\]]*)\]/);
  assert.ok(m, "forwards.mjs must carry the exported FORWARDABLE_NAMES literal");
  const literal = m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
  const r = runLib(`env_forwardable_names "${FORWARDS_MJS}"`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split(/\s+/), literal);
  assert.ok(literal.includes("GH_TOKEN"), "GH_TOKEN is forwardable — the store is its one proxy-mode source");
  assert.ok(!literal.includes("GREENPT_API_KEY"), "a provider key is never on the forwardable vocabulary");
});

test("#347: env_forwardable_names refuses when node is absent (fail-closed, no silent pass)", () => {
  const r = spawnSync("/bin/bash", ["-c", 'source "$LIB" || exit 9\nenv_forwardable_names "$1"', "run", "--", FORWARDS_MJS], {
    encoding: "utf8",
    env: { ...process.env, PATH: "/nonexistent-envcheck-stub", LIB },
  });
  assert.equal(r.status, 1, "a missing node must refuse, never pass");
  assert.match(r.stderr, /node not found/);
});

test("#347: env_forwardable_names refuses when forwards.mjs is missing", () => {
  withEnvFile("GH_TOKEN=\n", (f) => {
    const mjs = join(f, "..", "forwards.mjs");
    const r = runLib(`env_forwardable_names "${mjs}"`);
    assert.equal(r.status, 1, "a missing vocabulary file must refuse, never pass");
    assert.match(r.stderr, /forwards\.mjs missing/);
    assert.match(r.stderr, /bin\/init-repo\.sh/);
  });
});

test("#347: env_forwardable_names refuses a forwards.mjs without a usable FORWARDABLE_NAMES export", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
  const mjs = join(dir, "forwards.mjs");
  writeFileSync(mjs, "export const OTHER = [];\n");
  try {
    const r = runLib(`env_forwardable_names "${mjs}"`);
    assert.equal(r.status, 1, "a module without the export must refuse, never pass");
    assert.match(r.stderr, /FORWARDABLE_NAMES/);
    assert.match(r.stderr, /never skips this check/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#347: env_forwardable_names refuses a syntactically broken forwards.mjs", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-fwd-"));
  const mjs = join(dir, "forwards.mjs");
  writeFileSync(mjs, "export const FORWARDABLE_NAMES = ;\n");
  try {
    const r = runLib(`env_forwardable_names "${mjs}"`);
    assert.equal(r.status, 1, "an unparseable module must refuse, never pass");
    assert.match(r.stderr, /cannot read the forwardable vocabulary/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#347: a name-only declared name supplied on the forwardable vocabulary passes the supply gate", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("#347: a name-only declared name supplied OFF the vocabulary dies and names the deliberate-vocabulary remedy", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "ZZPROBE_EXTRA=\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\nZZPROBE_EXTRA=supplied\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "an off-vocabulary supply is the #347 pass-then-discard hole — the gate must refuse");
    assert.match(r.stderr, /ZZPROBE_EXTRA/);
    assert.match(r.stderr, /not on the forwardable vocabulary/);
    assert.match(r.stderr, /FORWARDABLE_NAMES/);
    assert.match(r.stderr, /or remove both lines/);
    assert.match(r.stderr, /GH_TOKEN TAILSCALE_AUTHKEY OBSIDIAN_API_KEY/, "the refusal lists the current vocabulary");
  }, { env: "GH_TOKEN=\n" });
});

test("#347: the unsupplied path never demands the vocabulary — extraction is lazy", () => {
  withProxyFixture(({ repo, home, envf }) => {
    rmSync(join(repo, ".sandcastle", "forwards.mjs"), { force: true });
    writeFileSync(envf, "GH_TOKEN=\n");
    const fwd = join(home, ".sandcastle-secrets", "forwards.env");
    writeFileSync(fwd, "SOMETHING_ELSE=x\n");
    chmodSync(fwd, 0o600);
    assert.ok(!existsSync(join(repo, ".sandcastle", "forwards.mjs")), "the fixture ships no forwards.mjs — extraction must not run");
    const r = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "declared-but-unsupplied still refuses (#337)");
    assert.match(r.stderr, /no supply path/);
    assert.doesNotMatch(r.stderr, /forwardable vocabulary/, "the vocabulary file is absent — a lazy gate must not demand it here");
  }, { env: "GH_TOKEN=\n" });
});

test("#347: the supply gate evaluates declared manifest names only — an off-vocabulary forwards line with no declared counterpart is never scanned (accepted residual: loadForwards drops it runner-side)", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\nZZORPHAN=never-shipped\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_check_forward_names "${envf}" "${fwd}"`);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("#347: the supply gate never scans ambient-only names — a host that declares nothing launches", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = spawnSync("bash", ["-c", `source "$LIB" || exit 9\nZZAMBIENT=ambient env_check_forward_names "${envf}" "${fwd}"`, "run"], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
  }, { env: "" });
});

test("#347: a valued non-provider line with no forward supply dies in proxy mode and names the migration", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=github_pat_e2e\n");
    writeFileSync(fwd, "TAILSCALE_AUTHKEY=tskey-e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "a valued line is a second source for a store value — names-only proxy mode refuses it");
    assert.match(r.stderr, /valued non-provider/);
    assert.match(r.stderr, /Move the value to/);
    assert.match(r.stderr, /or delete the line/);
  });
});

test("#337 stage 2: the both-copies posture is refused — valued on-vocabulary AND supplied by forwards.env dies (the store is the one source)", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=github_pat_e2e\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "the stage-1 tolerance is dropped — a valued .env line refuses even when the forward supplies the same name");
    assert.match(r.stderr, /valued non-provider/);
    assert.match(r.stderr, /GH_TOKEN/);
    assert.match(r.stderr, /Move the value to/);
    assert.match(r.stderr, /or delete the line/);
    assert.ok(!r.stderr.includes("github_pat_e2e"), "the value is never echoed");
  });
});

test("#347: a valued on-vocabulary line NOT supplied by forwards.env still dies (a stray shadow value, supply never rescues it)", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=shadow-value\n");
    writeFileSync(fwd, "TAILSCALE_AUTHKEY=tskey-e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`);
    assert.equal(r.status, 1, "a valued vocabulary name without a forward supply is exactly the re-paste drift — refuse");
    assert.match(r.stderr, /GH_TOKEN/);
  });
});

test("#347: a valued OFF-vocabulary line dies even when supplied — the remedy names the vocabulary change", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "ZZPROBE_CANARY=seed\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\nZZPROBE_CANARY=seed\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ZZPROBE_CANARY/);
    assert.match(r.stderr, /FORWARDABLE_NAMES/);
  });
});

test("#347: a names-only .env passes the valued gate — the manifest is the only surface, ambient vars are invisible", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GH_TOKEN=\nTAILSCALE_AUTHKEY=\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = spawnSync("bash", ["-c", `source "$LIB" || exit 9\nZZAMBIENT=ambient env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}"`, "run"], {
      encoding: "utf8", env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
  });
});

test("#347: valued provider-named lines stay the provider gate's business — the valued gate skips them", () => {
  withForwardsFixture(({ envf, fwd }) => {
    writeFileSync(envf, "GREENPT_API_KEY=sk-store-e2e\n");
    writeFileSync(fwd, "GH_TOKEN=github_pat_e2e\n");
    chmodSync(fwd, 0o600);
    const r = runLib(`env_refuse_proxy_valued_nonprovider_entries "${envf}" "${fwd}" GREENPT_API_KEY`);
    assert.equal(r.status, 0, r.stderr);
  });
});

test("#528 env_declared_names: a key whose first character is not a letter is skipped, valid siblings still declared", () => {
  withEnvFile("GH_TOKEN=github_pat_e2e\n1BAD_START=y\n_OK=z\n", (f) => {
    const r = runLib(`env_declared_names "${f}"`);
    assert.equal(r.status, 0, r.stderr);
    const names = r.stdout.split("\n").filter(Boolean);
    assert.deepEqual(names, ["GH_TOKEN", "_OK"], "the digit-leading key is not a declared name; letter/underscore-leading keys are");
  });
});

test("#528 env_assert_key_agreement refuses a non-string (object) apiKey — same empty_credential class, provider named", () => {
  withModels(JSON.stringify({ providers: { greenpt: { apiKey: { nested: "sk-object" } }, tensorx: { apiKey: "${TENSORX_API_KEY}" } } }), (m) => {
    const r = runLib(`env_assert_key_agreement "${m}" GREENPT_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /empty-string apiKey/, "a non-string apiKey lands in the empty_credential class (parse-owner parity)");
    assert.match(r.stderr, /greenpt/);
    assert.ok(!r.stderr.includes("sk-object"), "the value must never be echoed");
  });
});
