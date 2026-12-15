import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CLEAN_LIB, INSTALLER, INSTALLER_ENTRIES, MANIFEST, makeCleanFixture, runClean } from "../../../harness/lib/cleankit.mjs";

test("clean seam: clean_dockerignore removes exactly the given entries and reports the outcome", () => {
  const dir = mkdtempSync(join(tmpdir(), "clean-seam-"));
  try {
    const LIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "clean.sh");
    const f = join(dir, ".dockerignore");
    writeFileSync(f, [...INSTALLER_ENTRIES, "dist/"].join("\n") + "\n");
    const r = spawnSync(
      "bash",
      ["-c", 'source "$LIB" && clean_dockerignore "$1" "${@:2}"', "x", f, ...INSTALLER_ENTRIES],
      { encoding: "utf8", env: { ...process.env, LIB } },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "trimmed");
    assert.equal(readFileSync(f, "utf8"), "dist/\n", "only the given entries may be stripped");
    writeFileSync(f, INSTALLER_ENTRIES.join("\n") + "\n");
    const r2 = spawnSync(
      "bash",
      ["-c", 'source "$LIB" && clean_dockerignore "$1" "${@:2}"', "x", f, ...INSTALLER_ENTRIES],
      { encoding: "utf8", env: { ...process.env, LIB } },
    );
    assert.equal(r2.stdout.trim(), "removed");
    assert.ok(!existsSync(f), "a .dockerignore left empty must be removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean seam: clean_npm_scripts removes only afk/sandcastle from package.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "clean-seam-"));
  try {
    const LIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "clean.sh");
    const f = join(dir, "package.json");
    writeFileSync(
      f,
      JSON.stringify({ scripts: { afk: "bin/afk.sh", sandcastle: "x", custom: "echo hi" } }, null, 2) + "\n",
    );
    const r = spawnSync("bash", ["-c", 'source "$LIB" && clean_npm_scripts "$1"', "x", f], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "afk sandcastle");
    const pkg = JSON.parse(readFileSync(f, "utf8"));
    assert.deepEqual(pkg.scripts, { custom: "echo hi" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#151: clean_npm_scripts prints EMPTY output when nothing matched — the header contract, byte-exact", () => {
  const dir = mkdtempSync(join(tmpdir(), "clean-seam-"));
  try {
    const LIB = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "clean.sh");
    const absent = spawnSync("bash", ["-c", 'source "$LIB" && clean_npm_scripts "$1"', "x", join(dir, "nope.json")], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
    assert.equal(absent.status, 0);
    assert.equal(absent.stdout.length, 0, `absent file must print nothing — got ${JSON.stringify(absent.stdout)}`);

    const f = join(dir, "package.json");
    writeFileSync(f, '{"name":"x"}');
    const r = spawnSync("bash", ["-c", 'source "$LIB" && clean_npm_scripts "$1"', "x", f], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.length, 0, `no-match must print nothing — got ${JSON.stringify(r.stdout)}`);
    assert.equal(readFileSync(f, "utf8"), '{"name":"x"}', "a script-free package.json must be untouched");

    const g = join(dir, "with-afk.json");
    writeFileSync(g, JSON.stringify({ scripts: { afk: "bin/afk.sh" } }, null, 2) + "\n");
    const m = spawnSync("bash", ["-c", 'source "$LIB" && clean_npm_scripts "$1"', "x", g], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
    assert.equal(m.status, 0);
    assert.equal(m.stdout, "afk\n");
    assert.equal(m.stdout.length, 4, "the matched path must still print the name with one trailing newline");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the clean seam is wired: the installer dispatches phase_clean; the module owns the call sites (#152 C2)", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/clean\.sh"$/m, "installer must source bin/lib/clean.sh");
  assert.match(src, /^  errtrap_phase "clean uninstall \(--clean\)"$/m, "--clean must be a named errtrap phase (#160 banner coverage)");
  assert.match(src, /^  phase_clean$/m, "the installer keeps only the dispatch — one owner of the call sites (the module returns; the branch exits, #174)");
  const mod = readFileSync(CLEAN_LIB, "utf8");
  assert.match(mod, /^  return 0\n\}$/m, "phase_clean must end in return 0 — bin/lib modules return to their caller, never exit in-module (#174 seam consistency)");
  assert.match(src, /^  phase_clean\n  exit 0$/m, "the installer's --clean branch must own the exit 0 right after the dispatch — no fall-through, so provisioning stays unreachable under --clean");
  assert.match(mod, /^phase_clean\(\) \{/m, "the uninstall entry must live in bin/lib/clean.sh");
  assert.match(mod, /clean_npm_scripts "package\.json"/, "the clean leg must remove installer-added npm scripts");
  assert.match(mod, /clean_dockerignore "\.dockerignore" \$\(dockerignore_entries root\)/, "the clean leg must strip exactly the single-source entry list (#141)");
  assert.match(mod, /shipmanifest_remove/, "the shipped launcher helpers must be removed via the shipped-files module (herdrrelease.sh used to survive a hand-copied list, #59; one owner since #152 C1)");
});
