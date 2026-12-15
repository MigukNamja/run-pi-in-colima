import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLEAN_DEVDEPS, INSTALLER, makeCleanFixture, runClean } from "../../../harness/lib/cleankit.mjs";

test("sandbox --clean removes the installer-added npm scripts, root .dockerignore, scaffold, launchers and shipped lib", () => {
  const dir = makeCleanFixture();
  try {
    const r = runClean(dir);
    assert.equal(r.status, 0, `--clean failed: ${r.stderr}`);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, undefined, "scripts.afk must be removed");
    assert.equal(pkg.scripts.sandcastle, undefined, "scripts.sandcastle must be removed");
    assert.ok(!existsSync(join(dir, ".dockerignore")), "pure-installer .dockerignore must be removed");
    assert.ok(!existsSync(join(dir, ".sandcastle")), ".sandcastle/ must be removed");
    assert.ok(!existsSync(join(dir, "bin", "afk.sh")), "bin/afk.sh must be removed");
    assert.ok(!existsSync(join(dir, "bin", "tui.sh")), "bin/tui.sh must be removed");
    assert.ok(!existsSync(join(dir, "bin", "lib", "envcheck.sh")), "shipped bin/lib/envcheck.sh must be removed");
    assert.ok(!existsSync(join(dir, "bin", "lib")), "empty bin/lib must not linger");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sandbox --clean keeps user-authored scripts and .dockerignore lines", () => {
  const dir = makeCleanFixture({ userScript: true, userDockerignore: true });
  try {
    const r = runClean(dir);
    assert.equal(r.status, 0, `--clean failed: ${r.stderr}`);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.custom, "echo user-authored", "user-authored script must survive");
    assert.ok(existsSync(join(dir, ".dockerignore")), "mixed .dockerignore must survive (user lines remain)");
    const di = readFileSync(join(dir, ".dockerignore"), "utf8");
    assert.ok(di.includes("dist/"), "user-authored .dockerignore line must survive");
    assert.ok(di.includes("# my build-context rules"), "user-authored comment must survive");
    assert.ok(!di.includes(".sandcastle/pi-sessions/"), "installer-added line must be stripped");
    assert.ok(!di.includes("node_modules"), "installer-added line must be stripped");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a second --clean run is a clean no-op (idempotent uninstall)", () => {
  const dir = makeCleanFixture();
  try {
    assert.equal(runClean(dir).status, 0, "first clean failed");
    const r = runClean(dir);
    assert.equal(r.status, 0, `second clean failed: ${r.stderr}`);
    assert.ok(r.stderr === "" || !r.stderr.includes("ERROR"), `second clean errored: ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
