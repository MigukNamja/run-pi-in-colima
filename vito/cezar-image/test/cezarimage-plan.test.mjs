import { test } from "node:test";
import assert from "node:assert/strict";
import { buildArgs, requireCleanTree, requirePinnedSha } from "../src/cezarimage/cezarimage-plan.mjs";
import { CezarImageError, SHA_LABEL } from "../src/cezarimage/cezarimage-shared.mjs";

const SHA = "a".repeat(40);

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
  const args = buildArgs({ sha: SHA, contextDir: "/ctx" });
  assert.deepEqual(args, [
    "build",
    "--build-arg", `CEZAR_SHA=${SHA}`,
    "--label", `${SHA_LABEL}=${SHA}`,
    "--tag", `vito-cezar:${"a".repeat(12)}`,
    "/ctx",
  ]);
  assert.equal(buildArgs({ sha: SHA, contextDir: "/c", tag: "t:1" }).includes("t:1"), true);
});

test("build args refuse an unpinned sha", () => {
  assert.throws(() => buildArgs({ sha: "vito", contextDir: "/c" }), CezarImageError);
});
