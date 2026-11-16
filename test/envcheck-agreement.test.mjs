/**
 * env_check_permissions' 0600 posture and env_assert_key_agreement's
 * declared-vs-baked custody contract (#126/#357), including the #528
 * non-string apiKey classification and the node-absent fail-closed shape.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIB, runLib, withEnvFile } from "./envcheck-helpers.mjs";

const AGREE_MODELS = JSON.stringify({
  providers: {
    greenpt: { apiKey: "$GREENPT_API_KEY" },
    tensorx: { apiKey: "${TENSORX_API_KEY}" },
    splash: { apiKey: "no key required" },
    omega: {},
  },
});

function withModels(body, fn) {
  const dir = mkdtempSync(join(tmpdir(), "envagree-"));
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

test("#528 env_assert_key_agreement refuses a non-string (object) apiKey — same empty_credential class, provider named", () => {
  withModels(JSON.stringify({ providers: { greenpt: { apiKey: { nested: "sk-object" } }, tensorx: { apiKey: "${TENSORX_API_KEY}" } } }), (m) => {
    const r = runLib(`env_assert_key_agreement "${m}" GREENPT_API_KEY TENSORX_API_KEY`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /empty-string apiKey/, "a non-string apiKey lands in the empty_credential class (parse-owner parity)");
    assert.match(r.stderr, /greenpt/);
    assert.ok(!r.stderr.includes("sk-object"), "the value must never be echoed");
  });
});
