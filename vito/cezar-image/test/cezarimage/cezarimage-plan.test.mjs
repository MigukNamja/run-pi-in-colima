import { test } from "node:test";
import assert from "node:assert/strict";
import { buildArgs, requireCleanTree, requirePinnedSha } from "../../src/cezarimage/cezarimage-plan.mjs";
import { CezarImageError, SHA_LABEL } from "../../src/cezarimage/cezarimage-shared.mjs";

const SHA = "a".repeat(40);
const PINS = { PI_CLI_PKG: "@earendil-works/pi-coding-agent@1.6.1", WEB_ACCESS_PKG: "pi-web-access@0.48.0", GITLEAKS_VERSION: "8.30.1", GITLEAKS_SHA256_X64: "x", GITLEAKS_SHA256_ARM64: "y", RW_VERSION: "9.9.9", NPM_VERSION: "12.2.3", MARKDOWN_VERSION: "3.10.2" };

test("an unpinned sha is refused", () => {
  for (const bad of ["", "vito", "HEAD", "abc123", "A".repeat(40), undefined]) {
    assert.throws(() => requirePinnedSha(bad), CezarImageError);
  }
  assert.equal(requirePinnedSha(SHA), SHA);
});

test("a dirty tree and a HEAD that is not the pinned sha are refused", () => {
  assert.throws(() => requireCleanTree({ head: SHA, porcelain: " M x\n", sha: SHA }), /dirty/);
  assert.throws(() => requireCleanTree({ head: "b".repeat(40), porcelain: "", sha: SHA }), /not the pinned/);
  requireCleanTree({ head: `${SHA}\n`, porcelain: "", sha: SHA });
});

test("build args carry the sha as build arg, label and tag", () => {
  const args = buildArgs({ sha: SHA, contextDir: "/ctx", pins: PINS, sources: "abc123def456" });
  assert.deepEqual(args, [
    "build",
    "--build-arg", `CEZAR_SHA=${SHA}`,
    "--build-arg", `PI_CLI_PKG=${PINS.PI_CLI_PKG}`,
    "--build-arg", `WEB_ACCESS_PKG=${PINS.WEB_ACCESS_PKG}`,
    "--build-arg", `GITLEAKS_VERSION=${PINS.GITLEAKS_VERSION}`,
    "--build-arg", `GITLEAKS_SHA256_X64=${PINS.GITLEAKS_SHA256_X64}`,
    "--build-arg", `GITLEAKS_SHA256_ARM64=${PINS.GITLEAKS_SHA256_ARM64}`,
    "--build-arg", `RW_VERSION=${PINS.RW_VERSION}`,
    "--build-arg", `NPM_VERSION=${PINS.NPM_VERSION}`,
    "--build-arg", `MARKDOWN_VERSION=${PINS.MARKDOWN_VERSION}`,
    "--label", `${SHA_LABEL}=${SHA}`,
    "--label", `runpi.cezar-image.sources=abc123def456`,
    "--tag", `vito-cezar:${"a".repeat(12)}`,
    "/ctx",
  ]);
  assert.equal(buildArgs({ sha: SHA, contextDir: "/c", tag: "t:1", pins: PINS, sources: "s" }).includes("t:1"), true);
  assert.ok(buildArgs({ sha: SHA, contextDir: "/c", pins: PINS, sources: "s" }).includes("runpi.cezar-image.sources=s"));
});

test("build args refuse an unpinned sha", () => {
  assert.throws(() => buildArgs({ sha: "vito", contextDir: "/c" }), CezarImageError);
});
