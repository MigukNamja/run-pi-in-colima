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
const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const AFK = resolve(import.meta.dirname, "..", "bin", "afk.sh");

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

// --- M9 + wiring: installer gate and AFK launcher preflight ------------

test("installer sources the lib and its gate uses quote-aware classification", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/envcheck\.sh"$/m, "installer must source bin/lib/envcheck.sh");
  assert.match(src, /env_secret_problem "\$ENV_FILE" "\$REQ_KEY"/, "the gate must classify via env_secret_problem");
  assert.ok(
    !src.includes('"$REQ_VAL" == PASTE_*'),
    "the old raw placeholder check (quote-blind) must be gone",
  );
});

test("M9: the installer refuses a models.json reference to any other var name", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(
    src,
    /\[\[ "\$KEY_VAR_NAME" == "GREENPT_API_KEY" \]\]/,
    "the extracted models.json var name must be checked against the one supported name",
  );
  assert.match(src, /wired to that name/, "the die message must name the supported ref");
});

test("installer ships envcheck.sh into provisioned repos (bin/lib) for the launcher", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /cp "\$SCRIPT_DIR\/lib\/envcheck\.sh" bin\/lib\/envcheck\.sh/, "the lib must be installed next to the generated launchers");
});

test("AFK launcher preflight uses the lib (M8) and re-checks the models.json var name (M9)", () => {
  const src = readFileSync(AFK, "utf8");
  assert.match(src, /source bin\/lib\/envcheck\.sh/, "afk.sh must source the shipped lib");
  assert.match(src, /env_secret_problem "\$ENVF" "\$k"/, "the preflight must classify via env_secret_problem");
  assert.ok(!src.includes("!= PASTE_*"), "the old quote-blind placeholder check must be gone");
  assert.match(
    src,
    /\[\[ "\$REF_NAME" == "GREENPT_API_KEY" \]\]/,
    "the launcher must re-check the models.json var name against the supported one",
  );
});

test("live bin/afk.sh stays byte-identical to the installer heredoc (lockstep)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  const m = src.match(/cat > bin\/afk\.sh <<'AFK_SH_EOF'\n([\s\S]*?)\nAFK_SH_EOF\n/);
  assert.ok(m, "the installer must carry the bin/afk.sh heredoc");
  assert.equal(m[1] + "\n", readFileSync(AFK, "utf8"), "live launcher and heredoc diverged");
});
