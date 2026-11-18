/**
 * #337: env_check_forward_names' supply posture — every empty .env name must
 * come from the store, exclusions and quoted-empty shapes included — and
 * env_require_forward's store-sourced launcher credential.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyProxyFamily, runLib, withEnvFile } from "./envcheck-helpers.mjs";

test("#337: env_check_forward_names passes when every empty .env name is supplied by the store", () => {
  withEnvFile("GREENPT_API_KEY=legacy-valued-line-unchanged\nGH_TOKEN=\n", (f) => {
    chmodSync(f, 0o600);
    copyProxyFamily(join(f, ".."));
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
    copyProxyFamily(join(f, ".."));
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
