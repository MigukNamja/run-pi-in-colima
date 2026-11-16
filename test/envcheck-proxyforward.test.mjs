/**
 * #343: env_refuse_proxy_provider_forward_entries — provider names (valued
 * or empty) in forwards.env, the every-offender list, and the stage-1 pass
 * shape.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runLib } from "./envcheck-helpers.mjs";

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
