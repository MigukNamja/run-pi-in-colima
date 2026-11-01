import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const INSTALLER = resolve(import.meta.dirname, "..", "bin", "init-repo.sh");
const CLEAN_LIB = resolve(import.meta.dirname, "..", "bin", "lib", "clean.sh");
const MANIFEST = resolve(import.meta.dirname, "..", "bin", "lib", "shipmanifest.sh");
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
  const LIB = resolve(import.meta.dirname, "..", "bin", "lib", "clean.sh");
  const dir = mkdtempSync(join(tmpdir(), "clean-seam-"));
  try {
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


const SHIPPED_LOCK_FILES = [
  "bin/afk.sh",
  "bin/tui.sh",
  "bin/lib/envcheck.sh",
  "bin/lib/herdrrelease.sh",
  "bin/lib/imagebuild.sh",
  "bin/lib/pimirror.sh",
  "bin/lib/nodedeps.sh",
  "bin/lib/afksync.sh",
];

function makeLockFixture() {
  const dir = mkdtempSync(join(tmpdir(), "clean-lock-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: "lock-fixture",
        version: "1.0.0",
        scripts: { afk: "bin/afk.sh", sandcastle: "npx tsx .sandcastle/main.mts" },
        devDependencies: { "@ai-hero/sandcastle": "0.12.0", tsx: "^4", zod: "^4" },
      },
      null, 2,
    ) + "\n",
  );
  mkdirSync(join(dir, ".sandcastle", "pi-sessions"), { recursive: true });
  writeFileSync(join(dir, ".sandcastle", "marker.txt"), "scaffold\n");
  writeFileSync(join(dir, ".sandcastle", ".env"), "GREENPT_API_KEY=fixture-not-real\n");
  writeFileSync(join(dir, ".sandcastle", "pi-sessions", "s1.jsonl"), "{}\n");
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  for (const f of SHIPPED_LOCK_FILES) writeFileSync(join(dir, f), "#!/usr/bin/env bash\n");
  writeFileSync(join(dir, ".dockerignore"), INSTALLER_ENTRIES.join("\n") + "\n");
  return dir;
}

test("characterization lock: non-TTY --clean aborts with the pinned refusal and removes nothing", () => {
  const dir = makeLockFixture();
  try {
    const r = spawnSync("bash", [INSTALLER, "--clean", dir], { encoding: "utf8", cwd: dir });
    assert.notEqual(r.status, 0, "non-TTY --clean without --yes must abort");
    assert.equal(
      r.stderr,
      "\x1b[31mERROR:\x1b[0m --clean without a TTY: re-run with --yes to confirm (deletes .sandcastle/ incl. .env + pi-sessions/).\n",
      "the refusal wording is pinned byte-exact",
    );
    assert.ok(existsSync(join(dir, ".sandcastle")), "abort must remove nothing: .sandcastle/ survives");
    assert.ok(existsSync(join(dir, "bin", "lib", "envcheck.sh")), "abort must remove nothing: shipped files survive");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, "bin/afk.sh", "abort must remove nothing: package.json untouched");
    assert.equal(pkg.devDependencies["@ai-hero/sandcastle"], "0.12.0", "abort must remove nothing: devDependencies untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("characterization lock: --yes removal order — .sandcastle → shipped files → devDeps → npm scripts → dockerignore → image hints → done", () => {
  const dir = makeLockFixture();
  const stubDir = mkdtempSync(join(tmpdir(), "clean-docker-stub-"));
  writeFileSync(join(stubDir, "docker"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(stubDir, "docker"), 0o755);
  try {
    const r = spawnSync(
      "bash",
      ["-c", '"$1" --clean --yes "$2" 2>&1', "bash", INSTALLER, dir],
      { encoding: "utf8", cwd: dir, env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}` } },
    );
    assert.equal(r.status, 0, `--clean --yes failed: ${r.stdout}${r.stderr}`);
    const out = r.stdout;
    const markers = [
      ".sandcastle/.env is being deleted",
      ".sandcastle/pi-sessions/ is being deleted",
      "removed .sandcastle/",
      "removed bin/afk.sh (launcher",
      "removed bin/lib/envcheck.sh (launcher helper",
      "removing devDependencies:",
      "removed npm scripts:afk sandcastle",
      "removed .dockerignore (it only held installer-added entries)",
      "docker rmi sandcastle:",
      "docker rmi sandcastle:",
      "host-side files",
      "uninstall complete",
    ];
    let pos = -1;
    for (const m of markers) {
      const at = out.indexOf(m, pos + 1);
      assert.ok(at > pos, `step out of order or missing: "${m}"`);
      pos = at;
    }
    assert.equal(
      (out.match(/docker rmi sandcastle:/g) || []).length,
      2,
      "both image tags must get exactly one rmi hint",
    );
    assert.ok(!existsSync(join(dir, ".sandcastle")), "step 3 must have removed .sandcastle/");
    for (const f of SHIPPED_LOCK_FILES) {
      assert.ok(!existsSync(join(dir, f)), `shipped-files step must have removed ${f}`);
    }
    assert.ok(!existsSync(join(dir, "bin", "lib")), "emptied bin/lib must not linger");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts.afk, undefined, "npm-scripts step must have removed scripts.afk");
    assert.ok(
      !pkg.devDependencies || pkg.devDependencies["@ai-hero/sandcastle"] === undefined,
      "devDeps step must have removed @ai-hero/sandcastle",
    );
    assert.ok(!existsSync(join(dir, ".dockerignore")), "dockerignore step must have removed the pure-installer file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stubDir, { recursive: true, force: true });
  }
});

test("README uninstall section states the full removal list", () => {
  const readme = readFileSync(README, "utf8");
  assert.ok(readme.includes("npm scripts"), "README uninstall must mention the installer-added npm scripts");
  assert.ok(readme.includes(".dockerignore"), "README uninstall must mention the root .dockerignore");
  assert.ok(readme.includes("bin/lib/"), "README uninstall must mention the shipped launcher helpers");
  assert.ok(
    readme.includes("shipmanifest.sh"),
    "README uninstall must point at bin/lib/shipmanifest.sh as the authoritative shipped set (#152 C1) — a README-side enumeration of the set is the subset-drift class itself",
  );
});
