/**
 * env_require_launch_credential's custody order (#219/#357): the store's
 * forwards.env when live, the .env demand only without a store, and the
 * launcher-scoped TAILSCALE requirement.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AFK, LAUNCHERLIB, LIB, TPL_AFK, TPL_TUI, withEnvFile } from "./envcheck-helpers.mjs";

test("#219/#357: env_require_launch_credential reads the store's forwards.env when the store is live", () => {
  const dir = mkdtempSync(join(tmpdir(), "envcheck-lcred-"));
  try {
    const fwd = join(dir, "forwards.env");
    writeFileSync(fwd, "TAILSCALE_AUTHKEY=tskey-auth-sandbox-realvalue\n");
    chmodSync(fwd, 0o600);
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ version: 1, providers: {} }));
    const r = spawnSync("bash", ["-c", `cd "${resolve(import.meta.dirname, "..", "..", "..")}" || exit 8\nsource "$LAUNCHERLIB" || exit 9\nRPI_PROXY_STORE_DIR="$1" env_require_launch_credential "${join(dir, "nope.env")}" TAILSCALE_AUTHKEY`, "run", dir], {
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
      const r = spawnSync("bash", ["-c", `cd "${resolve(import.meta.dirname, "..", "..", "..")}" || exit 8\nsource "$LAUNCHERLIB" || exit 9\nRPI_PROXY_STORE_DIR="$1" env_require_launch_credential "$2" TAILSCALE_AUTHKEY`, "run", dir, f], {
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
  const tuiLive = readFileSync(resolve(import.meta.dirname, "..", "..", "..", "bin", "tui.sh"), "utf8");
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
