/**
 * The imagebuild family's package-parse sibling: pi_state_packages reads
 * the rendered pi-install loop (empty for the package-less AFK
 * Dockerfile), and the committed template's render is the parse's
 * tripwire — template drift must surface here, not silently blind the
 * manifest.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { run, BAKED, DF_WITH_PKGS, DF_AFK } from "./imagebuild-helpers.mjs";

test("pi_state_packages parses the rendered pi-install loop; empty for the package-less AFK Dockerfile", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PKGS);
    writeFileSync(join(dir, "Dockerfile.afk"), DF_AFK);
    const r = run(dir, 'pi_state_packages Dockerfile');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split("\n"), ["@a/scope", "pi-two", "pi-web-access"]);
    const afk = run(dir, 'pi_state_packages Dockerfile.afk');
    assert.equal(afk.status, 0, afk.stderr);
    assert.equal(afk.stdout, "", "the AFK image bakes no pi-packages — the manifest scopes itself to pi-core");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_packages parses the committed template's render — template drift must surface here", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  const df = resolve(import.meta.dirname, "..", "..", "..", "..", "..", ".sandcastle", "Dockerfile");
  const tpl = resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "tpl", "Dockerfile.tpl");
  const rendered = join(dir, "rendered-from-tpl");
  const synList = BAKED.map((p) => `"${p}@9.9.9"`).join(" ") + " ";
  const rr = spawnSync(
    "bash",
    ["-c", [
      "set -euo pipefail",
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "render.sh"))}`,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "image", "pimirror.sh"))}`,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "seamcontract.sh"))}`,
      `source ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "image", "imagebuild.sh"))}`,
      `render_template ${JSON.stringify(rendered)} ${JSON.stringify(tpl)} "GITLEAKS_RUN=$(cat ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "tpl", "gitleaks.tpl"))})" "RW_VERSION=$(repowise_pin)" "GHFETCH_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "tpl", "ghfetch.sh.tpl"))})" "GITCRED_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "tpl", "gitcred.sh.tpl"))})" "TSTRIAL_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "tpl", "tstrial.sh.tpl"))})" "HOLD_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "tpl", "hold.sh.tpl"))})" "PIWORK_PRINTF_ARGS=$(render_printf_args ${JSON.stringify(resolve(import.meta.dirname, "..", "..", "..", "..", "..", "bin", "lib", "slice", "tpl", "piwork.sh.tpl"))})" "NPM_EXTENSIONS=${synList}" "PI_CLI_PKG=@earendil-works/pi-coding-agent@9.9.9" "PROVIDER_KEY_NAMES=GREENPT_API_KEY KAPITSA_API_KEY TENSORX_API_KEY"  $(seam_dockerfile_render_values)`,
      `pimirror_stamp_append ${JSON.stringify(rendered)} Dockerfile.tpl "$PIMIRROR_TPL_SHA_DOCKERFILE"`,
    ].join("\n")],
    { encoding: "utf8" },
  );
  assert.equal(rr.status, 0, `template render failed: ${rr.stderr}`);
  try {
    const r = run(dir, `pi_state_packages '${rendered}'`);
    assert.equal(r.status, 0, r.stderr);
    const names = r.stdout.trim().split("\n").map((t) => {
      assert.match(t, /^[@A-Za-z0-9/._-]+(@[0-9][0-9A-Za-z.+-]*)?$/, `unexpected install token: ${t}`);
      return t.replace(/@[0-9][0-9A-Za-z.+-]*$/, "");
    });
    assert.deepEqual(
      names,
      BAKED,
      "the parse is pinned to the committed template's render — if the template's pi-install line shape changes, this test is the tripwire (else drift detection goes silently blind)",
    );
    if (existsSync(df)) {
      const lr = run(dir, `pi_state_packages '${df}'`);
      assert.equal(lr.status, 0, lr.stderr);
      const live = lr.stdout.trim().split("\n").map((t) => t.replace(/@[0-9][0-9A-Za-z.+-]*$/, ""));
      assert.deepEqual(live, BAKED, "the provisioned Dockerfile's package list diverged from the template");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
