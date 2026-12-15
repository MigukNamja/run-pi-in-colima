import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { IMAGE_INSTALL, INSTALL, PINS, ROOT, isolatedPath, makeCezarinstallFixture, runInstallScript, stub } from "./cezarinstall-fixture.mjs";

function withNpm(fx) {
  const log = join(fx.base, "npm.log");
  stub(fx.bin, "npm", `echo "$@" >> "${log}"; mkdir -p node_modules; echo '{}' > node_modules/.package-lock.json`);
  return log;
}

test("install copies the workflow into .ai/cezar/workflows and runs npm ci in the target", () => {
  const fx = makeCezarinstallFixture();
  const log = withNpm(fx);
  rmSync(join(fx.target, "node_modules/.package-lock.json"));
  const r = runInstallScript(fx, []);
  const dest = join(fx.target, ".ai/cezar/workflows/afk-ticket.yaml");
  assert.equal(readFileSync(dest, "utf8"), readFileSync(join(fx.target, "vito/cezar/afk-ticket.yaml"), "utf8"));
  assert.match(readFileSync(log, "utf8"), /^ci\b/);
  assert.match(r.out, /ok\s+libs/);
});

test("a second install changes nothing: no npm ci, workflow untouched", () => {
  const fx = makeCezarinstallFixture();
  const log = withNpm(fx);
  rmSync(join(fx.target, "node_modules/.package-lock.json"));
  runInstallScript(fx, []);
  const dest = join(fx.target, ".ai/cezar/workflows/afk-ticket.yaml");
  const before = { npm: readFileSync(log, "utf8"), mtime: statSync(dest).mtimeMs, stamp: existsSync(join(fx.target, "node_modules/.cezar-install-stamp")) };
  assert.ok(before.stamp);
  const second = runInstallScript(fx, []);
  assert.equal(second.status, 0, second.out + second.err);
  assert.equal(readFileSync(log, "utf8"), before.npm);
  assert.equal(statSync(dest).mtimeMs, before.mtime);
});

test("a changed lockfile re-runs npm ci", () => {
  const fx = makeCezarinstallFixture();
  const log = withNpm(fx);
  rmSync(join(fx.target, "node_modules/.package-lock.json"));
  runInstallScript(fx, []);
  writeFileSync(join(fx.target, "package-lock.json"), '{"changed":true}\n');
  runInstallScript(fx, []);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2);
});

test("a failed library install names its command and output tail, and the launch is not ready", () => {
  const fx = makeCezarinstallFixture();
  stub(fx.bin, "npm", 'echo "npm error simulated registry failure" >&2; exit 3');
  rmSync(join(fx.target, "node_modules/.package-lock.json"));
  const r = runInstallScript(fx, []);
  assert.equal(r.status, 1);
  assert.match(r.err, /^install: the library install failed, exit 3: bash .*safeinstall\.sh host ci --no-audit --no-fund/);
  assert.match(r.err, /npm error simulated registry failure/);
  const landed = realpathSync(fx.target);
  assert.match(r.err, new RegExp(`install: fix: cd ${landed.replaceAll(".", "\\.")} && bash .*safeinstall\\.sh host ci`));
  assert.ok(!existsSync(join(fx.target, "node_modules/.cezar-install-stamp")));
  assert.doesNotMatch(r.out, /all ok/);
});

test("--check never writes: no workflow copy, no npm", () => {
  const fx = makeCezarinstallFixture();
  const log = withNpm(fx);
  const r = runInstallScript(fx, ["--check"]);
  assert.equal(r.status, 1);
  assert.ok(!existsSync(join(fx.target, ".ai")));
  assert.ok(!existsSync(log));
});

test("install never fetches tools: a missing gitleaks stays a gap and curl is not called", () => {
  const fx = makeCezarinstallFixture();
  withNpm(fx);
  rmSync(join(fx.bin, "gitleaks"));
  const log = join(fx.base, "curl.log");
  stub(fx.bin, "curl", `echo "$@" >> "${log}"`);
  const r = runInstallScript(fx, [], { PATH: isolatedPath(fx) });
  assert.equal(r.status, 1);
  assert.ok(!existsSync(log));
  assert.match(r.out, /missing\s+gitleaks/);
});

function imageRun(fx, env = {}) {
  const clean = { ...process.env };
  return spawnSync("/bin/bash", [IMAGE_INSTALL], {
    encoding: "utf8",
    env: { ...clean, PATH: isolatedPath(fx), CEZAR_BIN_DIR: fx.bin, GITLEAKS_VERSION: PINS.gitleaks, GITLEAKS_SHA256_X64: "0".repeat(64), GITLEAKS_SHA256_ARM64: "0".repeat(64), RW_VERSION: PINS.repowise, MARKDOWN_VERSION: PINS.markdown, PI_CLI_PKG: "pkg@0.0.0", ...env },
  });
}

test("image-install fetches gitleaks sha256-checked and a bad digest installs nothing", () => {
  const fx = makeCezarinstallFixture();
  rmSync(join(fx.bin, "gitleaks"));
  rmSync(join(fx.bin, "repowise"));
  stub(fx.bin, "curl", 'while [ "$#" -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done; echo not-a-tarball > "$out"');
  stub(fx.bin, "uname", 'case "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) echo "Linux x86_64" ;; esac');
  const r = imageRun(fx);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /gitleaks download or sha256 check failed/);
  assert.ok(!existsSync(join(fx.bin, "gitleaks")));
});

test("image-install refuses to run without its pins", () => {
  const fx = makeCezarinstallFixture();
  const r = imageRun(fx, { RW_VERSION: "" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /RW_VERSION is not set/);
});

test("image-install passes when the tools already carry the pins", () => {
  const fx = makeCezarinstallFixture();
  const r = imageRun(fx);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /image tools ok/);
});

test("the split: install.sh holds no tool installer and image-install.sh holds no repo-setup", () => {
  const install = readFileSync(INSTALL, "utf8");
  const image = readFileSync(IMAGE_INSTALL, "utf8");
  assert.doesNotMatch(install, /install_gitleaks|install_repowise/);
  assert.doesNotMatch(readFileSync(join(ROOT, "vito/cezar/lib/setup.sh"), "utf8"), /install_gitleaks|install_repowise/);
  assert.match(install, /install_workflow/);
  assert.match(install, /install_libs/);
  const tools = readFileSync(join(ROOT, "vito/cezar/lib/tools.sh"), "utf8");
  assert.match(tools, /install_gitleaks/);
  assert.match(tools, /install_repowise/);
  assert.match(image, /tools_install_all/);
  assert.match(image, /tools_census/);
  assert.doesNotMatch(image, /install_workflow|install_libs|TARGET/);
});
