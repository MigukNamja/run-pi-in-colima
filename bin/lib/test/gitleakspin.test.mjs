/**
 * Seam: #498 — the gitleaks pin-freshness probe. One module
 * (bin/lib/gitleakspin.sh) owns the canonical pin (version + both sha256
 * checksums), a TTL-gated single-flight release check over a cache file, and
 * the one-line stale-pin notice. The contract under test here: the notice
 * prints from the cache with zero network calls; the refresh is silent on
 * every failure (offline, throttled, error-body, toolless), advances the TTL
 * window on failure, makes exactly one bounded call per window with no
 * timeout(1) and no jq, never wedges a launch (backgrounded, all fds
 * redirected), never leaks into the child's env/stdin/argv, and never
 * changes the caller's exit status. Every branch of gitleakspin_fetch_tag is
 * bounded by the same fetch timeout — the gh arm's auth-status guard included
 * (#565): a wedged guard is killed near its bound and falls through to the
 * curl arm, so no network stall on either probe outlives the bound. The
 * launcher probe arms make zero calls.
 * The literal pin sites (action.yml, hook, Dockerfiles) are asserted against
 * the module's pin by .github/scripts/test/citestjob.test.mjs; this suite only checks that
 * the canonical file exists at the pin the consumers claim.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BASH, CACHE_REL, MODULE, noticeLine, now, ROOT, moduleHarnessStandalone } from "./gitleakspin-helpers.mjs";
import { AFK_SH, TUI_SH } from "./gitleakspin-launchers.mjs";
import { writeStampValues } from "../../../harness/lib/stampvalues.mjs";
import { cpTree } from "../../../harness/lib/cptree.mjs";

const INSTALLER = resolve(ROOT, "bin", "init-repo.sh");

function copyLibTree(tree) {
  readdirSync(resolve(ROOT, "bin", "lib"), { withFileTypes: true })
    .filter((f) => !f.isDirectory())
    .forEach((f) => copyFileSync(resolve(ROOT, "bin", "lib", f.name), join(tree, "lib", f.name)));
  mkdirSync(join(tree, "lib", "image"), { recursive: true });
  readdirSync(resolve(ROOT, "bin", "lib", "image"), { withFileTypes: true })
    .filter((f) => f.isFile())
    .forEach((f) => copyFileSync(resolve(ROOT, "bin", "lib", "image", f.name), join(tree, "lib", "image", f.name)));
  for (const lib of ["envchecklib", "image/pimirrorlib", "afkreportlib", "image/imagebuildlib"]) cpTree(resolve(ROOT, "bin", "lib", lib), join(tree, "lib", lib), { recursive: true });
  writeStampValues(join(tree, "lib", "image", "pimirrorlib"));
  ["Dockerfile.tpl", "Dockerfile.afk.tpl"].forEach((f) => {
    copyFileSync(resolve(ROOT, "bin", "lib", "slice", "tpl", f), join(tree, "lib", "slice", "tpl", f));
  });
}


function assertLauncherCallSites(name, src) {
  assert.ok(src.includes("source bin/lib/launcherprelude.sh 2>/dev/null"), `${name} sources the launch prelude with the shipped guard`);
  assert.match(src, /^launcher_notices (colored|plain)$/m, `${name} calls the notice step once`);
  const probeIdx = src.indexOf(name === "bin/afk.sh" ? "AFK preflight: OK" : "TUI preflight: OK");
  const noticeIdx = src.indexOf("launcher_notices");
  assert.ok(probeIdx !== -1 && noticeIdx > probeIdx, `${name}: the probe arm must exit before the notice step`);
}

function assertPreludeCallSites() {
  const src = readFileSync(resolve(ROOT, "bin", "lib", "launcherprelude.sh"), "utf8");
  assert.ok(src.includes("command -v gitleakspin_notice"), "the prelude guards the module's absence");
  assert.ok(src.includes("gitleakspin_notice"), "the prelude calls the notice");
  assert.ok(src.includes("( gitleakspin_refresh ) </dev/null >/dev/null 2>&1 &"), "the prelude backgrounds the refresh with all fds redirected");
}


function assertCacheGitignored(gitignore) {
  [".gitleaks-release-check", ".gitleaks-release-check.lock", ".gitleaks-release-check.tmp.*"].forEach((line) => {
    assert.ok(gitignore.split("\n").includes(line), `the tracked .sandcastle/.gitignore ignores ${line}`);
  });
  ["bin/lib/slice/afkslicelib/stageextras.sh", "bin/lib/slice/interactiveslicelib/renderdocker.sh"].forEach((gen) => {
    assert.ok(readFileSync(resolve(ROOT, gen), "utf8").includes("'.gitleaks-release-check'"), `${gen} appends the cache to generated .gitignores`);
  });
}


test("#498 the provisioned repo: the module ships byte-identical, the launch prelude carries the call sites, the installer wires the sync, the cache paths are gitignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "gitleakspin-ship-"));
  try {
    const entries = spawnSync(BASH, ["-c", "set -euo pipefail; source bin/lib/slice/shipmanifest.sh; shipmanifest_entries"], { cwd: ROOT, encoding: "utf8" }).stdout.trim().split("\n");
    assert.ok(entries.includes("bin/lib/gitleakspin.sh"), "the manifest carries the module");

    const tree = join(dir, "tree");
    mkdirSync(join(tree, "lib", "slice", "tpl"), { recursive: true });
    copyLibTree(tree);

    const workdir = join(dir, "work");
    mkdirSync(join(workdir, "bin", "lib", "slice"), { recursive: true });
    copyFileSync(resolve(ROOT, "bin", "lib", "slice", "shipmanifest.sh"), join(workdir, "bin", "lib", "slice", "shipmanifest.sh"));
    cpTree(resolve(ROOT, "bin", "lib", "slice", "shipmanifestlib"), join(workdir, "bin", "lib", "slice", "shipmanifestlib"), { recursive: true });
    writeFileSync(join(workdir, "bin", "lib", "gitleakspin.sh"), "GITLEAKS_VERSION=drifted\n");
    const repair = spawnSync(BASH, ["-c", `set -euo pipefail; source bin/lib/slice/shipmanifest.sh; shipmanifest_ship ${JSON.stringify(tree)}`], { cwd: workdir, encoding: "utf8" });
    assert.equal(repair.status, 0, `ship failed: ${repair.stderr}`);
    assert.equal(
      readFileSync(join(workdir, "bin", "lib", "gitleakspin.sh"), "utf8"),
      readFileSync(MODULE, "utf8"),
      "the shipped module restores the canonical bytes",
    );

    const shipped = moduleHarnessStandalone(join(tree, "lib", "gitleakspin.sh"), join(dir, "cache-root"));
    mkdirSync(join(dir, "cache-root", ".sandcastle"), { recursive: true });
    writeFileSync(join(dir, "cache-root", CACHE_REL), `attempt=${now()}\nlatest=v8.99.9\n`);
    const r = shipped.run("gitleakspin_report_sync");
    assert.equal(r.status, 0, `the shipped module must run the sync end-to-end: ${r.stderr}`);
    assert.equal(r.stdout, `${noticeLine("8.30.1", "v8.99.9")}\n`, "the shipped module's notice is the canonical line");

    const afkSrc = readFileSync(AFK_SH, "utf8");
    const tuiSrc = readFileSync(TUI_SH, "utf8");
    [["bin/afk.sh", afkSrc], ["bin/tui.sh", tuiSrc]].forEach(([name, src]) => assertLauncherCallSites(name, src));
    assertPreludeCallSites();

    const instSrc = readFileSync(INSTALLER, "utf8");
    assert.ok(instSrc.includes('source "$SCRIPT_DIR/lib/gitleakspin.sh"'), "the installer sources the module");
    const reportIdx = instSrc.indexOf("gitleakspin_report_sync || true");
    const dockerIdx = instSrc.indexOf("docker daemon unreachable");
    assert.ok(reportIdx !== -1 && dockerIdx !== -1 && reportIdx > dockerIdx, "the installer runs the sync after the docker guards");

    const gitignore = readFileSync(resolve(ROOT, ".sandcastle", ".gitignore"), "utf8");
    assertCacheGitignored(gitignore);

    const mapSrc = readFileSync(resolve(ROOT, "harness", "lib", "coveragemap-shell.mjs"), "utf8");
    assert.match(mapSrc, /owner: "gitleakspin"/, "the coverage map owns the module");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
