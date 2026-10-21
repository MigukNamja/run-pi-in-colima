// Seam: `bin/init-repo.sh --clean` uninstall completeness (issue #41, M5).
// Behavioral tests run the REAL installer script's --clean path against
// sandbox fixtures (git init + hand-built files in a temp dir) — never
// against a live provisioning (the path is destructive by design and never
// touches this repo: the fixture is passed as the REPO argument and nothing
// escapes it).
//
// Spec, independent of the implementation — uninstall must "remove
// everything the installer put in the repo":
//   - the installer-added npm scripts `afk` + `sandcastle` are removed;
//     user-authored script entries survive;
//   - the root .dockerignore is removed when it only holds installer
//     entries; user-authored lines survive (the file is only deleted when
//     nothing else remains);
//   - the launcher helper bin/lib/envcheck.sh (shipped to provisioned repos
//     by #39) goes with the launchers;
//   - README's uninstall section states the full list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const README = resolve(import.meta.dirname, "..", "README.md");

const INSTALLER_ENTRIES = [
  "node_modules",
  ".git",
  ".sandcastle/.env",
  ".sandcastle/pi-sessions/",
  ".sandcastle/logs/",
  ".sandcastle/worktrees/",
  ".sandcastle/.image-build-hash",
  ".sandcastle/.image-build-hash-afk",
];

function makeFixture({ userScript = false, userDockerignore = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "clean-fixture-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  const scripts = { afk: "bin/afk.sh", sandcastle: "npx tsx .sandcastle/main.mts" };
  if (userScript) scripts.custom = "echo user-authored";
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture", version: "1.0.0", scripts, devDependencies: {} }, null, 2) + "\n",
  );
  mkdirSync(join(dir, ".sandcastle"));
  writeFileSync(join(dir, ".sandcastle", "marker.txt"), "scaffold\n");
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  writeFileSync(join(dir, "bin", "afk.sh"), "#!/usr/bin/env bash\n");
  writeFileSync(join(dir, "bin", "tui.sh"), "#!/usr/bin/env bash\n");
  writeFileSync(join(dir, "bin", "lib", "envcheck.sh"), "# shipped helper\n");
  const lines = userDockerignore ? ["# my build-context rules", "dist/", ...INSTALLER_ENTRIES] : [...INSTALLER_ENTRIES];
  writeFileSync(join(dir, ".dockerignore"), lines.join("\n") + "\n");
  return dir;
}

function runClean(fixture) {
  return spawnSync("bash", [INSTALLER, "--clean", "--yes", fixture], {
    encoding: "utf8",
    cwd: fixture,
  });
}

test("sandbox --clean removes the installer-added npm scripts, root .dockerignore, scaffold, launchers and shipped lib", () => {
  const dir = makeFixture();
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
  const dir = makeFixture({ userScript: true, userDockerignore: true });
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
  const dir = makeFixture();
  try {
    assert.equal(runClean(dir).status, 0, "first clean failed");
    const r = runClean(dir);
    assert.equal(r.status, 0, `second clean failed: ${r.stderr}`);
    assert.ok(r.stderr === "" || !r.stderr.includes("ERROR"), `second clean errored: ${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clean seam: clean_dockerignore removes exactly the given entries and reports the outcome", () => {
  const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "clean.sh");
  const dir = mkdtempSync(join(tmpdir(), "clean-seam-"));
  try {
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
    // pure case → file removed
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
  const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "clean.sh");
  const dir = mkdtempSync(join(tmpdir(), "clean-seam-"));
  try {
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
  // The contract comment promises "empty output when nothing matched"; both
  // no-match paths used to print exactly one newline (a phantom empty name
  // for any future consumer reading stdout directly — the sole caller hides
  // it via command-substitution stripping). Byte-exact assertions, no trim:
  // the existing trim-based tests stay green either way, so this pins the
  // bytes. Case 3 pins that the fix didn't stop printing on the matched path.
  const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "clean.sh");
  const dir = mkdtempSync(join(tmpdir(), "clean-seam-"));
  try {
    // 1. Absent file: no output at all, exit 0.
    const absent = spawnSync("bash", ["-c", 'source "$LIB" && clean_npm_scripts "$1"', "x", join(dir, "nope.json")], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
    assert.equal(absent.status, 0);
    assert.equal(absent.stdout.length, 0, `absent file must print nothing — got ${JSON.stringify(absent.stdout)}`);

    // 2. Script-free package.json: no output, exit 0, file untouched on disk.
    const f = join(dir, "package.json");
    writeFileSync(f, '{"name":"x"}');
    const r = spawnSync("bash", ["-c", 'source "$LIB" && clean_npm_scripts "$1"', "x", f], {
      encoding: "utf8",
      env: { ...process.env, LIB },
    });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.length, 0, `no-match must print nothing — got ${JSON.stringify(r.stdout)}`);
    assert.equal(readFileSync(f, "utf8"), '{"name":"x"}', "a script-free package.json must be untouched");

    // 3. od-style sanity: a package.json WITH afk still yields exactly "afk\n".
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

test("installer wires the clean seam: sources the lib, cleans scripts + .dockerignore + shipped lib", () => {
  const src = readFileSync(INSTALLER, "utf8");
  assert.match(src, /^source "\$SCRIPT_DIR\/lib\/clean\.sh"$/m, "installer must source bin/lib/clean.sh");
  assert.match(src, /clean_npm_scripts "package\.json"/, "the clean block must remove installer-added npm scripts");
  assert.match(src, /clean_dockerignore "\.dockerignore"/, "the clean block must clean the root .dockerignore");
  assert.match(src, /clean_dockerignore "\.dockerignore" \$\(dockerignore_entries root\)/, "the clean block must strip exactly the single-source entry list (#141)");
  assert.ok(src.includes("rm -f \"$f\""), "the shipped launcher helper must be removed too");
  assert.ok(
    /for f in \$\{SHIPPED_FILES\[@\]\+\"\$\{SHIPPED_FILES\[@\]\}"\}; do[\s\S]*?rm -f "\$f"/.test(src),
    "the shipped launcher helpers must be removed via the shipped-files manifest (herdrrelease.sh used to survive a hand-copied list, #59)",
  );
});

test("README uninstall section states the full removal list", () => {
  const readme = readFileSync(README, "utf8");
  assert.ok(readme.includes("npm scripts"), "README uninstall must mention the installer-added npm scripts");
  assert.ok(readme.includes(".dockerignore"), "README uninstall must mention the root .dockerignore");
  assert.ok(readme.includes("bin/lib/"), "README uninstall must mention the shipped launcher helpers");
  assert.ok(readme.includes("envcheck.sh"), "README uninstall must mention the shipped launcher helper envcheck.sh");
  assert.ok(
    readme.includes("herdrrelease.sh"),
    "README uninstall must mention the shipped launcher helper herdrrelease.sh (removed since #59)",
  );
});
