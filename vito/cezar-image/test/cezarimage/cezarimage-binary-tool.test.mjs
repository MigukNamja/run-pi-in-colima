import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PINNED, addTool, binaryRow, digestOf, fetchedUrls, installed, installedIs, makeFixture, PAYLOAD, runTools } from "./cezarimage-binary-tool-helpers.mjs";

const URL_X64 = "https://github.com/benomahony/zanity/releases/download/v0.7.1/zanity-linux-x86_64";

test("the pinned single-file asset is downloaded, digest-checked and installed for the host arch", () => {
  const fx = makeFixture({ machine: "x86_64" });
  const r = runTools(fx);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(fetchedUrls(fx), [URL_X64]);
  assert.ok(installedIs(fx), "the installed file is not the release asset that was fetched");
  assert.equal(statSync(installed(fx)).mode & 0o111, 0o111, "the installed tool is not executable");
});

test("the aarch64 host fetches the aarch64 asset", () => {
  const fx = makeFixture({ machine: "aarch64" });
  assert.equal(runTools(fx).status, 0, "the aarch64 install must succeed");
  assert.match(fetchedUrls(fx)[0], /\/zanity-linux-aarch64$/);
});

test("a tool already at the pinned version is left alone: the second install fetches nothing", () => {
  const fx = makeFixture();
  addTool(fx, "zanity", "0.7.1");
  assert.equal(runTools(fx).status, 0);
  assert.deepEqual(fetchedUrls(fx), [], "a correct install must not re-download");
});

test("an asset whose digest is not the pinned one is refused and nothing is installed", () => {
  const fx = makeFixture({ row: binaryRow("a".repeat(64)) });
  const r = runTools(fx);
  assert.equal(r.status, 1);
  assert.match(r.err, new RegExp(`zanity sha256 mismatch \\(${URL_X64.replace(/[/.]/g, "\\$&")}\\)`));
  assert.ok(!installedIs(fx), "a digest mismatch must not leave the fetched file on PATH");
});

test("a download failure names the url and installs nothing", () => {
  const fx = makeFixture();
  fx.env.CURL_FAIL = "1";
  const r = runTools(fx);
  assert.equal(r.status, 1);
  assert.match(r.err, new RegExp(`zanity download failed \\(${URL_X64.replace(/[/.]/g, "\\$&")}\\)`));
  assert.ok(!installedIs(fx));
});

test("a machine with no published build is named instead of guessed at", () => {
  const fx = makeFixture({ machine: "riscv64" });
  const r = runTools(fx);
  assert.equal(r.status, 1);
  assert.match(r.err, /no zanity build for Linux riscv64/);
  assert.deepEqual(fetchedUrls(fx), [], "an unsupported machine must not fetch anything");
});

test("the census passes only for a zanity that reports the pinned version", () => {
  const good = makeFixture();
  addTool(good, "zanity", "0.7.1");
  assert.equal(runTools(good, "census").status, 0);

  const stale = makeFixture();
  addTool(stale, "zanity", "0.7.0");
  const wrong = runTools(stale, "census");
  assert.equal(wrong.status, 1);
  assert.match(wrong.err, /census: zanity is missing from the image/);

  const absent = makeFixture();
  const missing = runTools(absent, "census");
  assert.equal(missing.status, 1);
  assert.match(missing.err, /census: zanity is missing from the image/);
});

test("the census refuses a zanity whose version merely starts with the pin", () => {
  const fx = makeFixture();
  addTool(fx, "zanity", "0.7.19");
  const r = runTools(fx, "census");
  assert.equal(r.status, 1);
  assert.match(r.err, /census: zanity is missing from the image/);
});

test("a zanity already on the host PATH is invisible to the fixture", (t) => {
  const fx = makeFixture();
  const poison = join(fx.base, "poison");
  mkdirSync(poison);
  writeFileSync(join(poison, "zanity"), `#!/bin/sh\necho "zanity ${PINNED.version}"\n`);
  chmodSync(join(poison, "zanity"), 0o755);
  const host = process.env.PATH;
  t.after(() => { process.env.PATH = host; });
  process.env.PATH = `${poison}:${host}`;
  const r = runTools(fx);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(fetchedUrls(fx), [URL_X64], "the host's zanity made the fixture skip the install");
  const census = runTools(makeFixture(), "census");
  assert.equal(census.status, 1, "the host's zanity made the census report a tool the image does not carry");
});

test("each host uses its own pinned digest, not the other arch's", () => {
  const armRow = binaryRow("a".repeat(64), digestOf(PAYLOAD));
  const arm = makeFixture({ machine: "aarch64", row: armRow });
  assert.equal(runTools(arm).status, 0, "the arm64 host installs on the arm64 digest");

  const x64 = makeFixture({ machine: "x86_64", row: armRow });
  const refused = runTools(x64);
  assert.equal(refused.status, 1, "the x86_64 host must not accept the arm64 digest");
  assert.match(refused.err, /zanity sha256 mismatch/);
});
