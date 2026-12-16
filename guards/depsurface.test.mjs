/**
 * Seam: .github/scripts/dependency-surface.json + .github/scripts/humanonlygate.mjs —
 * the always-on dependency surface (#942). The checker refuses a staged or landed
 * diff that adds a dependency, changes a lockfile, or edits the run-download
 * allowlist, its guard, or the surface's own file and enforcer, whatever
 * AFK_HUMAN_ONLY says; a scripts-only package.json edit passes; a plain terminal
 * commit is exempt through the hook's PI_CODING_AGENT marker.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCRIPTS = join(ROOT, ".github", "scripts");
const SURFACE = join(SCRIPTS, "dependency-surface.json");
const PKG = { name: "x", scripts: { test: "a" }, dependencies: { left: "1.0.0" } };

function run(cwd, args, env = {}) {
  const e = { ...process.env, ...env };
  delete e.AFK_HUMAN_ONLY;
  delete e.NODE_OPTIONS;
  return spawnSync(args[0], args.slice(1), { cwd, encoding: "utf8", env: { ...e, ...env } });
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "depsurface-"));
  const git = (argv) => run(dir, ["git", ...argv]);
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@t"]);
  git(["config", "user.name", "t"]);
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  for (const f of ["humanonlygate.mjs", "human-only-paths.json", "dependency-surface.json"]) {
    copyFileSync(join(SCRIPTS, f), join(dir, ".github", "scripts", f));
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify(PKG, null, 2));
  writeFileSync(join(dir, "package-lock.json"), "{}\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  const staged = () => run(dir, ["node", ".github/scripts/humanonlygate.mjs", "check", "--staged"]);
  return { dir, git, staged };
}

function withFixture(fn) {
  const f = fixture();
  try {
    fn(f);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
}

test("the surface parses, carries a reason per entry and names the dependency keys", () => {
  const set = JSON.parse(readFileSync(SURFACE, "utf8"));
  for (const e of [...set.paths, ...set.manifests]) assert.ok(e.reason.length >= 20, `${e.path}: a reason per entry`);
  const paths = set.paths.map((e) => e.path);
  for (const p of ["package-lock.json", ".github/scripts/run-download-allowlist.json", "guards/rundownloads.test.mjs", ".github/scripts/dependency-surface.json", ".github/scripts/humanonlygate.mjs", "vito/cezar/lib/tools.list"]) {
    assert.ok(paths.includes(p), `${p} is on the surface`);
  }
  for (const m of set.manifests) {
    for (const k of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "engines", "packageManager"]) assert.ok(m.keys.includes(k), `${m.path} guards ${k}`);
    assert.ok(!m.keys.includes("scripts"), `${m.path} leaves scripts editable`);
  }
});

test("a staged dependency addition or lockfile change is refused with the remedy, with AFK_HUMAN_ONLY unset", () => {
  withFixture(({ dir, git, staged }) => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...PKG, dependencies: { left: "1.0.0", right: "2.0.0" } }, null, 2));
    git(["add", "-A"]);
    const dep = staged();
    assert.equal(dep.status, 1, dep.stderr);
    assert.match(dep.stderr, /package\.json \(keys: dependencies\)/);
    assert.match(dep.stderr, /human install ticket/);
    assert.match(dep.stderr, /--no-verify/);
    git(["reset", "-q", "--hard", "HEAD"]);
    writeFileSync(join(dir, "package-lock.json"), '{"a":1}\n');
    git(["add", "-A"]);
    const lock = staged();
    assert.equal(lock.status, 1, lock.stderr);
    assert.match(lock.stderr, /path: package-lock\.json/);
  });
});

test("a scripts-only package.json edit passes", () => {
  withFixture(({ dir, git, staged }) => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...PKG, scripts: { test: "b", lint: "c" } }, null, 2));
    git(["add", "-A"]);
    const r = staged();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /humanonly-gate: checked/);
  });
});

test("the surface's own file and enforcer cannot be edited by a session", () => {
  withFixture(({ dir, git, staged }) => {
    writeFileSync(join(dir, ".github", "scripts", "dependency-surface.json"), "{}\n");
    git(["add", "-A"]);
    assert.equal(staged().status, 1);
  });
});

test("the landing form refuses the same diff when it arrives without the hook, naming ready-for-human", () => {
  withFixture(({ dir, git }) => {
    git(["checkout", "-q", "-b", "side"]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...PKG, devDependencies: { tool: "1.0.0" } }, null, 2));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "add dep"]);
    const r = run(dir, ["node", ".github/scripts/humanonlygate.mjs", "check", "--base", "main", "--head", "side"]);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /ready-for-human/);
    assert.match(r.stderr, /devDependencies/);
  });
});

test("a merge carrying the surface verbatim from its other parent passes at commit time", () => {
  withFixture(({ dir, git, staged }) => {
    git(["checkout", "-q", "-b", "probe"]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...PKG, dependencies: { left: "1.0.0", right: "2.0.0" } }, null, 2));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "bump"]);
    git(["checkout", "-q", "-b", "feature", "main"]);
    writeFileSync(join(dir, "README.md"), "feature work\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "feature"]);
    git(["merge", "--no-commit", "probe"]);
    const r = staged();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /carried verbatim from a merge parent/);
  });
});

test("a merge resolved to content no parent holds is still refused", () => {
  withFixture(({ dir, git, staged }) => {
    git(["checkout", "-q", "-b", "probe"]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...PKG, dependencies: { left: "1.0.0", right: "2.0.0" } }, null, 2));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "bump"]);
    git(["checkout", "-q", "-b", "feature", "main"]);
    writeFileSync(join(dir, "README.md"), "feature work\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "feature"]);
    git(["merge", "--no-commit", "probe"]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...PKG, dependencies: { left: "1.0.0", right: "9.9.9" } }, null, 2));
    git(["add", "-A"]);
    const r = staged();
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /package\.json \(keys: dependencies\)/);
  });
});

test("a merge carrying a declared image path passes under lock; a resolution to new content is refused", () => {
  withFixture(({ dir, git }) => {
    mkdirSync(join(dir, "bin", "lib"), { recursive: true });
    writeFileSync(join(dir, "bin", "lib", "launcherlib.sh"), "#!/bin/sh\nversion=1\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "image base"]);
    git(["checkout", "-q", "-b", "feature"]);
    writeFileSync(join(dir, "README.md"), "feature work\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "feature"]);
    git(["checkout", "-q", "-b", "probe", "main"]);
    writeFileSync(join(dir, "bin", "lib", "launcherlib.sh"), "#!/bin/sh\nversion=2\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "bump image"]);
    git(["checkout", "-q", "feature"]);
    git(["merge", "--no-commit", "probe"]);
    const gate = (env) => run(dir, ["node", ".github/scripts/humanonlygate.mjs", "check", "--staged"], env);
    const carried = gate({ AFK_HUMAN_ONLY: "1" });
    assert.equal(carried.status, 0, carried.stderr);
    assert.match(carried.stdout, /carried verbatim from a merge parent/);
    writeFileSync(join(dir, "bin", "lib", "launcherlib.sh"), "#!/bin/sh\nversion=3\n");
    git(["add", "-A"]);
    const fresh = gate({ AFK_HUMAN_ONLY: "1" });
    assert.equal(fresh.status, 1, fresh.stderr);
    assert.match(fresh.stderr, /human-only image path set/);
  });
});

test("an unparseable manifest or a missing surface file is a refusal, never a skip", () => {
  withFixture(({ dir, git, staged }) => {
    writeFileSync(join(dir, "package.json"), "{ not json");
    git(["add", "-A"]);
    const bad = staged();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /undecided/);
    git(["reset", "-q", "--hard", "HEAD"]);
    rmSync(join(dir, ".github", "scripts", "dependency-surface.json"));
    writeFileSync(join(dir, "x.txt"), "x\n");
    git(["add", "-A"]);
    const missing = staged();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /undecided/);
  });
});
