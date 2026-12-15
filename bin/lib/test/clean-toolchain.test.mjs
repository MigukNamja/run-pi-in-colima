import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CLEAN_DEVDEPS, INSTALLER_ENTRIES, makeCleanFixture, runClean } from "../../../harness/lib/cleankit.mjs";
import { runCleanWithToolchain } from "../../../harness/lib/cleanenvkit.mjs";

test("clean_remove_devdeps seam: npm absent with node present warns but the verdict stays 'uninstall complete'", () => {
  const dir = makeCleanFixture({ devDeps: CLEAN_DEVDEPS });
  try {
    const { status, stdout, stderr } = runCleanWithToolchain(dir, { withNpm: false });
    assert.equal(status, 0, `--clean must still exit 0: ${stderr}`);
    const combined = stdout + stderr;
    assert.ok(
      combined.includes("node/npm not available — devDependencies (@ai-hero/sandcastle, tsx, zod) were NOT removed from package.json."),
      `the devDeps warning must fire: ${combined}`,
    );
    assert.ok(combined.includes("uninstall complete"), "a best-effort warning must not flip the verdict to WITH WARNINGS");
    assert.ok(!combined.includes("WITH WARNINGS"), `no warning verdict: ${combined}`);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.devDependencies["@ai-hero/sandcastle"], "0.12.0", "devDependencies must be untouched when npm is absent");
    assert.equal(pkg.scripts.afk, undefined, "the scripts leg still runs — node is present");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean_remove_devdeps seam: node and npm both absent flips the verdict to WITH WARNINGS via the scripts leg", () => {
  const dir = makeCleanFixture({ devDeps: CLEAN_DEVDEPS });
  try {
    const { status, stdout, stderr } = runCleanWithToolchain(dir, { withNode: false, withNpm: false });
    assert.equal(status, 0, `--clean must still exit 0: ${stderr}`);
    const combined = stdout + stderr;
    assert.ok(
      combined.includes("node/npm not available — devDependencies (@ai-hero/sandcastle, tsx, zod) were NOT removed from package.json."),
      `the devDeps warning must fire: ${combined}`,
    );
    assert.ok(
      combined.includes("uninstall finished WITH WARNINGS — see above (scaffold is gone; fix the remaining issue manually)"),
      `the scripts leg (node -e) fails without node — CLEAN_FAILED=1, verdict WITH WARNINGS: ${combined}`,
    );
    assert.ok(!combined.includes("uninstall complete"), "the clean verdict must not render");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, "bin/afk.sh", "scripts untouched without node");
    assert.equal(pkg.devDependencies["@ai-hero/sandcastle"], "0.12.0", "devDependencies untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean_trim_dockerignore seam: an absent .dockerignore stays unmentioned and the run completes", () => {
  const dir = makeCleanFixture();
  rmSync(join(dir, ".dockerignore"));
  try {
    const r = runClean(dir);
    assert.equal(r.status, 0, `--clean failed: ${r.stderr}`);
    const combined = r.stdout + r.stderr;
    assert.ok(!combined.includes(".dockerignore"), `an absent .dockerignore must stay unmentioned: ${combined}`);
    assert.ok(combined.includes("uninstall complete"), "the run completes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean_trim_dockerignore seam: an installer-only .dockerignore is removed with its own note", () => {
  const dir = makeCleanFixture();
  try {
    const r = runClean(dir);
    assert.equal(r.status, 0, `--clean failed: ${r.stderr}`);
    assert.ok(
      (r.stdout + r.stderr).includes("removed .dockerignore (it only held installer-added entries)"),
      `the installer-only note must render: ${r.stdout}${r.stderr}`,
    );
    assert.ok(!existsSync(join(dir, ".dockerignore")), "the file must be gone");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean_trim_dockerignore seam: a mixed .dockerignore is trimmed with its own note and user lines survive", () => {
  const dir = makeCleanFixture({ userDockerignore: true });
  try {
    const r = runClean(dir);
    assert.equal(r.status, 0, `--clean failed: ${r.stderr}`);
    assert.ok(
      (r.stdout + r.stderr).includes("stripped installer-added entries from .dockerignore (your own lines are kept)"),
      `the mixed-file note must render: ${r.stdout}${r.stderr}`,
    );
    const di = readFileSync(join(dir, ".dockerignore"), "utf8");
    assert.ok(di.includes("dist/"), "user lines survive the trim");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean seam: clean_dockerignore reports untouched (and keeps the file) when no entry matches", () => {
  const dir = mkdtempSync(join(tmpdir(), "clean-seam-"));
  try {
    const LIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "clean.sh");
    const f = join(dir, ".dockerignore");
    writeFileSync(f, "dist/\nnode_modules/\n");
    const r = spawnSync(
      "bash",
      ["-c", 'source "$LIB" && clean_dockerignore "$1" "${@:2}"', "x", f, ...INSTALLER_ENTRIES],
      { encoding: "utf8", env: { ...process.env, LIB } },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "untouched", "no installer entry present → untouched, not removed");
    assert.equal(readFileSync(f, "utf8"), "dist/\nnode_modules/\n", "the file survives untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
