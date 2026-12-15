/**
 * Dockerfetch family — the ghfetch helper's own contract.
 *
 * The baked helper must be a POSIX /bin/sh script (no dash-hostile syntax),
 * it must verify a digest passed as its final argument and discard the
 * artifact on a mismatch, and it must refuse a wrong argument count instead
 * of guessing.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { extractHelper } from "./dockerfetch-render.mjs";
import { makeDockerfetchFixture } from "./dockerfetch-sandbox.mjs";
import { sha256 } from "./dockerfetch-tarballs.mjs";
import { assertParsedAsPosixSh } from "./dockerfetch-assertkit.mjs";

test("the baked ghfetch helper extracts cleanly and parses under sh (dash, not bash)", (t) => {
  const helper = extractHelper();
  assert.match(helper, /^#!\/bin\/sh\n/, "the helper must be a POSIX /bin/sh script");
  assert.doesNotMatch(helper, /\[\[/, "no [[ — the image shell is dash");
  assert.doesNotMatch(helper, /\blocal\b/, "no local — dash has none");
  assert.doesNotMatch(helper, /\bfunction\s/, "no function keyword — POSIX only");
  assert.doesNotMatch(helper, /\bdeclare\b/, "no declare — POSIX only");
  assertParsedAsPosixSh(t, helper, "ghfetch.sh");
});

test("the helper verifies a matching pinned digest and discards the artifact on a mismatch", (t) => {
  const fx = makeDockerfetchFixture(t);
  const dest = join(fx.dir, "helper-out.tar.gz");
  const asset = `fd-v10.5.0-${fx.arch}-unknown-linux-musl.tar.gz`;
  const ok = fx.runHelper(["sharkdp/fd", "v10.5.0", asset, dest, sha256(fx.tarballs.fd)]);
  assert.equal(ok.status, 0, `verified fetch must succeed: ${ok.stderr}`);
  assert.match(ok.stdout, /fetched via direct/);
  const bad = fx.runHelper(["sharkdp/fd", "v10.5.0", asset, dest, "0".repeat(64)]);
  assert.notEqual(bad.status, 0, "a digest mismatch must fail the helper");
  assert.match(bad.stderr, /sha256 mismatch for /, "the mismatch message must name the asset");
  assert.equal(existsSync(dest), false, "the mismatched artifact must be discarded");
});

test("the helper refuses a wrong argument count instead of guessing", (t) => {
  const fx = makeDockerfetchFixture(t);
  const r = fx.runHelper(["sharkdp/fd", "v10.5.0", "asset-only-three"]);
  assert.equal(r.status, 2, "usage refusal exits 2");
  assert.match(r.stderr, /usage: ghfetch /);
});
