/**
 * Dockerfetch family — the tool-baking step's install behavior.
 *
 * Run against the stubbed network and the served payloads: direct retries
 * ride out a 5xx flap without touching api.github.com, an exhausted direct
 * path falls back to the API asset route serving the same bytes, both paths
 * dying names the asset, the tag and both URLs, and every digest or
 * upstream-checksum mismatch fails the build with nothing partial installed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { specializeStep } from "./dockerfetch-render.mjs";
import { makeDockerfetchFixture } from "./dockerfetch-sandbox.mjs";
import { sha256 } from "./dockerfetch-tarballs.mjs";
import { assertInstalls } from "./dockerfetch-assertkit.mjs";

test("a 5xx flap on the direct URL is retried and rides out with NO api.github.com request", (t) => {
  const fx = makeDockerfetchFixture(t);
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r, lines } = fx.run(frag, { STUB_DIRECT_FAILS: "2" });
  assert.equal(r.status, 0, `the fragment must ride out the flap: ${r.stderr}`);
  const all = lines();
  assert.deepEqual(all.filter((l) => l.startsWith("https://api.github.com/")), [], "the API fallback must never fire while retries succeed");
  const direct = all.filter((l) => l.startsWith("https://github.com/"));
  assert.equal(direct.length, 7, "5 assets: fd burns 2 failed attempts then succeeds, the rest fetch first-try");
  assert.equal(direct.filter((l) => l === direct[0]).length, 3, "the first asset shows 2 failed attempts + 1 success");
  assertInstalls(fx, ["fd", "rg", "uv"]);
});

test("when the direct URL 5xxs on every attempt, the API asset fallback serves the same bytes", (t) => {
  const fx = makeDockerfetchFixture(t);
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r, lines } = fx.run(frag, { STUB_DIRECT_DEAD: "1" });
  assert.equal(r.status, 0, `the API fallback must complete the build: ${r.stderr}`);
  const all = lines();
  const direct = all.filter((l) => l.startsWith("https://github.com/"));
  assert.equal(direct.length, 30, "5 assets × exactly 6 direct attempts before falling back");
  for (const url of new Set(direct)) {
    assert.equal(direct.filter((l) => l === url).length, 6, `each direct URL must exhaust all 6 attempts: ${url}`);
  }
  const api = all.filter((l) => l.startsWith("https://api.github.com/"));
  assert.equal(api.length, 10, "at most two API requests per asset: 5 lookups + 5 asset fetches");
  api.forEach((l, i) => {
    if (i % 2 === 0) {
      assert.match(l, /releases\/tags\//, "the fallback must resolve the tag BEFORE any asset fetch");
    } else {
      assert.match(l, /releases\/assets\//, "the asset fetch must follow its tag lookup");
    }
  });
  assert.equal(all.filter((l) => l === "header Accept: application/octet-stream").length, 5, "every asset fetch carries Accept: application/octet-stream");
  assertInstalls(fx, ["fd", "rg", "uv"]);
});

test("when both paths fail the build dies naming the asset, the tag and both URLs", (t) => {
  const fx = makeDockerfetchFixture(t);
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r, lines } = fx.run(frag, { STUB_DIRECT_DEAD: "1", STUB_API_DEAD: "1" });
  assert.notEqual(r.status, 0, "both paths dead must fail the build");
  const err = r.stderr;
  assert.match(err, /FAILED to download fd-v10\.5\.0-[a-z0-9_]+-unknown-linux-musl\.tar\.gz \(tag v10\.5\.0\)/, "the message must name the asset and tag");
  assert.match(err, /https:\/\/github\.com\/sharkdp\/fd\/releases\/download\/v10\.5\.0\//, "the message must name the direct URL");
  assert.match(err, /https:\/\/api\.github\.com\/repos\/sharkdp\/fd\/releases\/tags\/v10\.5\.0/, "the message must name the API URL");
  assert.equal(existsSync(join(fx.bin, "fd")), false, "no partial install");
  assert.equal(existsSync(join(fx.bin, "rg")), false, "no partial install");
  assert.equal(existsSync(join(fx.bin, "uv")), false, "no partial install");
  assert.deepEqual(lines().filter((l) => l.startsWith("https://api.github.com/") && /assets\//.test(l)), [], "an unresolvable tag must not reach the asset endpoint");
});

test("a tarball whose digest misses fd's real pin fails the build (the pin is enforced)", (t) => {
  const fx = makeDockerfetchFixture(t);
  const frag = specializeStep(fx.stage);
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "a digest mismatch against the baked fd pin must fail the build");
  assert.match(r.stderr, /sha256 mismatch for fd-v10\.5\.0-[a-z0-9_]+-unknown-linux-musl\.tar\.gz \(tag v10\.5\.0\)/);
  assert.equal(existsSync(join(fx.bin, "fd")), false, "the mismatched tarball must never be installed");
});

test("a ripgrep tarball whose upstream .sha256 disagrees fails the build and is never installed", (t) => {
  const fx = makeDockerfetchFixture(t, { rgSha: "wrong" });
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "the standalone sha256sum statement must fail the build on a mismatch");
  assert.match(r.stdout, /FAILED/, "sha256sum must name the failed artifact");
  assert.match(r.stderr, /WARNING/, "sha256sum must summarize the mismatch on stderr");
  assert.equal(existsSync(join(fx.bin, "fd")), true, "fd passed its own pin before rg failed");
  assert.equal(existsSync(join(fx.bin, "rg")), false, "the tampered rg must never be installed");
  assert.equal(existsSync(join(fx.bin, "uv")), false, "the step must stop at the failed verification");
});

test("a uv tarball whose upstream .sha256 disagrees fails the build and is never installed", (t) => {
  const fx = makeDockerfetchFixture(t, { uvSha: "wrong" });
  const frag = specializeStep(fx.stage, { fdPin: sha256(fx.tarballs.fd) });
  const { r } = fx.run(frag);
  assert.notEqual(r.status, 0, "the standalone sha256sum statement must fail the build on a mismatch");
  assert.equal(existsSync(join(fx.bin, "fd")), true);
  assert.equal(existsSync(join(fx.bin, "rg")), true, "honest ripgrep installed before uv failed");
  assert.equal(existsSync(join(fx.bin, "uv")), false, "the tampered uv must never be installed");
});
