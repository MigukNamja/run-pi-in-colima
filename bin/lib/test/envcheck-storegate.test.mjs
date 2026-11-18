/**
 * The #357 store gate: env_proxy_store_has_keys/env_proxy_store_live over
 * RPI_PROXY_STORE_DIR, env_store_provider_key_names' derivation and fail
 * closes, and GH_TOKEN's byte-identical legacy refusal.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALLER, LIB, runLib, withEnvFile, withProxyFixture } from "./envcheck-helpers.mjs";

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
