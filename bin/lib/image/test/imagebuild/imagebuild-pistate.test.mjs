/**
 * The imagebuild family's pi-state sibling: the manifest's version column
 * resolves from the HOST's installs under bare names (pinned tokens
 * included, #232) and degrades instead of failing, the freshness
 * round-trip, and the drift render that forces a rebuild (#153).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runImagebuildCase, writePkg, DF_WITH_PKGS, DF_AFK, DF_WITH_PINNED_PKGS } from "./imagebuild-helpers.mjs";

test("pi_state_manifest: pi-core version + per-package versions (pretty and compact package.json, absent fallbacks)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const home = join(dir, "home");
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PKGS);
    writePkg(home, "pi-two", '{\n  "name": "pi-two",\n  "version": "2.0.1",\n  "description": "pretty (npm-written) shape"\n}\n');
    writePkg(home, "pi-web-access", '{"name":"pi-web-access","version":"1.4.2"}');
    const r = runImagebuildCase(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      [
        "pi-core 1.2.3",
        "pkg @a/scope absent",
        "pkg pi-two 2.0.1",
        "pkg pi-web-access 1.4.2",
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest degrades, never fails: no pi on PATH → pi-core absent; empty package list → pi-core line only", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    writeFileSync(join(dir, "Dockerfile.afk"), DF_AFK);
    const noPi = runImagebuildCase(dir, 'pi_state_manifest Dockerfile.afk', { extraEnv: { PI_FAIL: "1" } });
    assert.equal(noPi.status, 0, noPi.stderr);
    assert.equal(noPi.stdout, "pi-core absent\n", "a host without pi yields a stable manifest that differs only when pi appears");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest resolves the PINNED tokens (the rendered norm) — version stripped before the host lookup, bare name recorded (#232)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const home = join(dir, "home");
    writePkg(home, "@a/scope", '{"name":"@a/scope","version":"1.0.4"}');
    writePkg(home, "pi-two", '{\n  "name": "pi-two",\n  "version": "2.0.1",\n  "description": "pretty (npm-written) shape"\n}\n');
    writePkg(home, "pi-web-access", '{"name":"pi-web-access","version":"1.4.2"}');
    const listArg = `'"@a/scope" "pi-two" "pi-web-access" '`;
    const list = runImagebuildCase(dir, `pimirror_decorate_list ${listArg}`, { extraEnv: { HOME: home } });
    assert.equal(list.status, 0, list.stderr);
    const pinned = list.stdout.replace(/\n$/, "");
    assert.equal(pinned, '"@a/scope@1.0.4" "pi-two@2.0.1" "pi-web-access@1.4.2" ', "the decorate path pins all three from the host installs (scope's leading @ survives)");
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PINNED_PKGS(pinned));
    const r = runImagebuildCase(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      [
        "pi-core 1.2.3",
        "pkg @a/scope 1.0.4",
        "pkg pi-two 2.0.1",
        "pkg pi-web-access 1.4.2",
      ],
      "pinned tokens must resolve to the host's installed versions under their BARE names — node_modules/<name@version> never exists, so the manifest recorded `absent` forever (#232)",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_manifest's version column is the HOST's install keyed by the bare name — never the pin text, never 'absent' while an install exists (#232)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    const home = join(dir, "home");
    writeFileSync(join(dir, "Dockerfile"), DF_WITH_PINNED_PKGS('"pi-two@2.0.1" "pi-gone@9.9.9" '));
    writePkg(home, "pi-two", '{"name":"pi-two","version":"2.0.9"}');
    const r = runImagebuildCase(dir, 'pi_state_manifest Dockerfile', { extraEnv: { HOME: home, PI_VERSION: "1.2.3" } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(
      r.stdout.trim().split("\n"),
      ["pi-core 1.2.3", "pkg pi-two 2.0.9", "pkg pi-gone absent"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_fresh / pi_state_write round-trip; a missing state file is NEVER fresh; set -e-safe in conditions", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    let r = runImagebuildCase(dir, 'pi_state_fresh .state "m1" && echo FRESH || echo NOT-FRESH');
    assert.equal(r.stdout.trim(), "NOT-FRESH", "missing state file → unknown baked state → forced rebuild (pre-#153 images refresh on first launch)");
    r = runImagebuildCase(dir, 'pi_state_write .state "m1" && pi_state_fresh .state "m1" && echo FRESH || echo NOT-FRESH');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "FRESH");
    r = runImagebuildCase(dir, 'pi_state_fresh .state "m2" && echo FRESH || echo NOT-FRESH; echo survived');
    assert.equal(r.stdout.trim(), "NOT-FRESH\nsurvived", "condition-context contract, like image_up_to_date");
    assert.equal(readFileSync(join(dir, ".state"), "utf8"), "m1\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pi_state_diff renders the drift and never fails (diff's differences-exit is swallowed)", () => {
  const dir = mkdtempSync(join(tmpdir(), "imagebuild-"));
  try {
    let r = runImagebuildCase(dir, 'pi_state_write .state "pi-core 1.2.3" && pi_state_diff .state "pi-core 9.9.9"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pi-core 1\.2\.3/, "old state on the left");
    assert.match(r.stdout, /pi-core 9\.9\.9/, "host state on the right");
    r = runImagebuildCase(dir, 'pi_state_diff .missing "pi-core 1.2.3"');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pi-core 1\.2\.3/, "missing state file → show the full manifest (first launch after the gate shipped)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
