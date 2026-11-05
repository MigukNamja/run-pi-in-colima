import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const ND = resolve(ROOT, "bin", "lib", "nodedeps.sh");
const ERRTRAP = resolve(ROOT, "bin", "lib", "errtrap.sh");
const HOST = "darwin-arm64";

function tree(platforms, withEsbuild = true) {
  const dir = mkdtempSync(join(tmpdir(), "nodedeps-"));
  const nm = join(dir, "node_modules");
  mkdirSync(nm, { recursive: true });
  if (withEsbuild) mkdirSync(join(nm, "esbuild"));
  for (const p of platforms) mkdirSync(join(nm, "@esbuild", p), { recursive: true });
  return { dir, nm, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function mismatch(nm, platform = HOST) {
  const r = spawnSync("bash", ["-c", 'source "$ND" && nd_esbuild_mismatch "$1" "$2"', "x", nm, platform], {
    encoding: "utf8",
    env: { ...process.env, ND },
  });
  return { found: r.stdout.trim(), mismatch: r.status === 0 };
}

function requireHost(nm, platform = HOST) {
  return spawnSync("bash", ["-c", 'source "$ND" && nd_require_host_platform "$1" "$2" bin/tui.sh', "x", nm, platform], {
    encoding: "utf8",
    env: { ...process.env, ND },
  });
}

function repair(nm, platform = HOST, stubBody = "exit 0") {
  const dir = mkdtempSync(join(tmpdir(), "ndrepair-"));
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash\n${stubBody}\n`);
  chmodSync(join(bin, "npm"), 0o755);
  const r = spawnSync(
    "bash",
    ["-c", 'source "$ND" && nd_repair "$1" "$2" install', "x", nm, platform],
    { encoding: "utf8", env: { ...process.env, ND, PATH: `${bin}:${process.env.PATH}`, STUB_NM: nm } },
  );
  return { ...r, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("only a wrong-platform esbuild is a mismatch", () => {
  const good = tree([HOST]);
  try { assert.equal(mismatch(good.nm).mismatch, false, "host platform present"); }
  finally { good.cleanup(); }

  const bad = tree(["linux-arm64"]);
  try {
    const m = mismatch(bad.nm);
    assert.equal(m.mismatch, true, "the live failure: linux binary, darwin host");
    assert.equal(m.found, "linux-arm64");
  } finally { bad.cleanup(); }

  const empty = tree([]);
  try {
    assert.equal(mismatch(empty.nm).mismatch, false, "no @esbuild dirs at all = not installed yet");
  } finally { empty.cleanup(); }

  const noEsbuild = tree(["linux-arm64"], false);
  try {
    assert.equal(mismatch(noEsbuild.nm).mismatch, false, "esbuild absent is the installer's job, not a launch blocker");
  } finally { noEsbuild.cleanup(); }
});

test("the launcher refusal names what is installed and the repair", () => {
  const bad = tree(["linux-arm64"]);
  try {
    const r = requireHost(bad.nm);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /found: linux-arm64/, "names the platform actually present");
    assert.match(r.stderr, new RegExp(`needs @esbuild/${HOST}`));
    assert.match(r.stderr, /rm -rf node_modules && npm ci/, "gives the exact host-side repair");
    assert.match(r.stderr, /Never run npm install inside the sandbox/, "names the cause, not just the symptom");
    assert.match(r.stderr, /bin\/tui\.sh/, "the context names the launcher");
  } finally { bad.cleanup(); }

  const good = tree([HOST]);
  try { assert.equal(requireHost(good.nm).status, 0, "a correct tree launches"); }
  finally { good.cleanup(); }
});

test("nd_repair: a successful reinstall proves it took and passes", () => {
  const bad = tree(["linux-arm64"]);
  try {
    const r = repair(bad.nm, HOST, `mkdir -p "$STUB_NM/@esbuild/${HOST}"`);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /reinstalling for darwin-arm64/);
  } finally { bad.cleanup(); }
});

test("#178 nd_repair: both npm attempts failing DIES LOUDLY and shows npm's error tail", () => {
  const bad = tree(["linux-arm64"]);
  try {
    const r = repair(bad.nm, HOST, 'echo "npm error EUSAGE: lockfile out of sync" >&2; exit 1');
    assert.equal(r.status, 1, `the repair must not report success: ${r.stderr}`);
    assert.match(r.stderr, /npm ci and npm install both failed/);
    assert.match(r.stderr, /node_modules was removed and NOT rebuilt/);
    assert.match(r.stderr, /npm error EUSAGE: lockfile out of sync/, "npm's own tail is printed — the only diagnostic");
    assert.doesNotMatch(r.stderr, /installer step failed/, "the explicit die owns the failure — no ERR banner");
  } finally { bad.cleanup(); }
});

test("#178 nd_repair: an install that produces NOTHING dies — absent is fine only BEFORE a repair", () => {
  const bad = tree(["linux-arm64"]);
  try {
    const r = repair(bad.nm, HOST, "exit 0");
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /still lacks @esbuild\/darwin-arm64 after reinstalling/);
    assert.match(r.stderr, /rm -rf node_modules && npm ci/, "still names the by-hand repair");
  } finally { bad.cleanup(); }
});

test("#178 nd_repair: its die stays silent under the installer's armed ERR trap", () => {
  const bad = tree(["linux-arm64"]);
  try {
    const dir = mkdtempSync(join(tmpdir(), "ndrepair-et-"));
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "npm"), "exit 0\n");
    chmodSync(join(bin, "npm"), 0o755);
    const script = join(dir, "fixture.sh");
    writeFileSync(
      script,
      [
        "set -euo pipefail",
        `ND="${ND}"`,
        `ET="${ERRTRAP}"`,
        'source "$ET"',
        "errtrap_install",
        'source "$ND"',
        'errtrap_phase "repo dependencies"',
        'nd_repair "$1" "$2" install',
      ].join("\n"),
    );
    const r = spawnSync("bash", [script, bad.nm, HOST], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_NM: bad.nm },
    });
    rmSync(dir, { recursive: true, force: true });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /still lacks @esbuild\/darwin-arm64 after reinstalling/);
    assert.doesNotMatch(r.stderr, /installer step failed/, "the die owns the report — the ERR trap stays silent");
  } finally { bad.cleanup(); }
});

test("the shared preflight runs the guard before any launcher execs a runner", () => {
  const lib = readFileSync(resolve(ROOT, "bin", "lib", "launcherlib.sh"), "utf8");
  const guard = lib.indexOf("nd_require_host_platform node_modules");
  assert.ok(guard > 0, "launcherlib.sh must call the guard");
  for (const tpl of ["tui.sh.tpl", "afk.sh.tpl"]) {
    const src = readFileSync(resolve(ROOT, "bin", "lib", "tpl", tpl), "utf8");
    const pre = src.indexOf("launcher_preflight\n");
    assert.ok(pre > 0, `${tpl} must call the shared preflight`);
    const exec = src.indexOf("npx @ai-hero/sandcastle");
    if (exec > 0) assert.ok(pre < exec, `${tpl}: preflight must precede the runner exec`);
  }
  const installer = readFileSync(resolve(ROOT, "bin", "init-repo.sh"), "utf8");
  assert.match(installer, /nd_repair node_modules/);
  assert.match(
    readFileSync(resolve(ROOT, "bin", "lib", "shipmanifest.sh"), "utf8"),
    /"bin\/lib\/nodedeps\.sh"/,
    "shipped next to the launchers",
  );
});
