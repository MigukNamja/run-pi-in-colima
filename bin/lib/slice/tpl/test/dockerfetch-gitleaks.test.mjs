/**
 * Dockerfetch family — the gitleaks install layer.
 *
 * Run against the stubbed network: the pinned release installs, verifies
 * against its baked digest and asserts its version; a digest mismatch, a
 * wrong served version or an unsupported architecture all fail the build
 * loudly with nothing installed; and the install rides the helper's API
 * fallback when the release URL flaps.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { specializeGitleaks } from "./dockerfetch-render.mjs";
import { makeDockerfetchFixture } from "./dockerfetch-sandbox.mjs";
import { sha256 } from "./dockerfetch-tarballs.mjs";
import { assertInstalls } from "./dockerfetch-assertkit.mjs";
import { spawnBackstopMs } from "../../../../../harness/lib/spawnbackstop.mjs";

test("the gitleaks layer installs the pinned release, verifies the digest and asserts the version (#497)", (t) => {
  const fx = makeDockerfetchFixture(t);
  const frag = specializeGitleaks(fx.stage, { pin: sha256(fx.tarballs.gitleaks) });
  const { r } = fx.run(frag);
  assert.equal(r.status, 0, `the gitleaks step must install the pinned release: ${r.stderr}`);
  const gl = join(fx.bin, "gitleaks");
  assert.ok(existsSync(gl), "BIN/gitleaks must be installed");
  const out = spawnSync(gl, ["version"], { encoding: "utf8", timeout: spawnBackstopMs() });
  assert.equal(out.status, 0, "the installed gitleaks must be executable");
  assert.match(out.stdout, /v8\.30\.1/, "the installed binary must be the served payload's bytes");
  assert.equal(existsSync(join(fx.stage, "tmp", "gitleaks.tgz")), false, "the tarball must be cleaned up");
  assert.equal(existsSync(join(fx.stage, "tmp", "gitleaks")), false, "the extracted binary must be cleaned up");
});

test("a gitleaks tarball whose digest misses the pin fails the build and is never installed (#497)", (t) => {
  const fx = makeDockerfetchFixture(t);
  const frag = specializeGitleaks(fx.stage, { pin: "0".repeat(64) });
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "a digest mismatch must fail the build");
  assert.match(r.stderr, /sha256 mismatch for gitleaks_8\.30\.1_linux_/, "the mismatch message must name the asset");
  assert.equal(existsSync(join(fx.bin, "gitleaks")), false, "the mismatched tarball must never be installed");
});

test("a gitleaks binary that reports the wrong version fails the build (#497)", (t) => {
  const fx = makeDockerfetchFixture(t, { gitleaksVersion: "v9.9.9" });
  const frag = specializeGitleaks(fx.stage, { pin: sha256(fx.tarballs.gitleaks) });
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "a version outside the pin must fail the build");
  assert.match(r.stderr, /gitleaks version mismatch: expected 8\.30\.1, got v9\.9\.9/, "the message must name both versions");
});

test("an unsupported architecture fails the gitleaks install loudly, never silently (#497)", (t) => {
  const fx = makeDockerfetchFixture(t);
  const frag = specializeGitleaks(fx.stage);
  const { r } = fx.run(frag, { STUB_UNAME_ARCH: "mips" });
  assert.notEqual(r.status, 0, "an unknown arch must fail the build");
  assert.match(r.stderr, /unsupported architecture for the gitleaks install: mips/, "the message must name the arch so the failure is actionable");
  assert.equal(existsSync(join(fx.bin, "gitleaks")), false, "nothing is installed on an unsupported arch");
});

test("the gitleaks install rides the helper's API fallback when the release URL flaps (#497)", (t) => {
  const fx = makeDockerfetchFixture(t);
  const frag = specializeGitleaks(fx.stage, { pin: sha256(fx.tarballs.gitleaks) });
  const { r } = fx.run(frag, { STUB_DIRECT_DEAD: "1" });
  assert.equal(r.status, 0, `the API fallback must complete the gitleaks install: ${r.stderr}`);
  assert.ok(existsSync(join(fx.bin, "gitleaks")), "the fallback serves the same pinned bytes");
});
