import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const SCRIPT = join(ROOT, "bin", "lib", "worktreeprovision.sh");
const SETUP = join(ROOT, "vito", "cezar", "lib", "setup.sh");
const OS = process.platform === "darwin" ? "darwin" : "linux";
const HOST = `${OS}-${process.arch}`;
const FOREIGN = OS === "darwin" ? "linux-x64" : "darwin-arm64";
const PINNED = process.version.slice(1);

function run(cmd, args, cwd, env = {}) {
  return spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, RPI_CONTAINER_PLATFORM: HOST, ...env } });
}

function git(cwd, argv) {
  const r = run("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...argv], cwd);
  assert.equal(r.status, 0, r.stderr);
}

function flavor(nm, plat, body) {
  const dir = join(nm, "@esbuild", plat);
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: `@esbuild/${plat}`, version: PINNED }));
  if (body === undefined) symlinkSync(process.execPath, join(dir, "bin", "esbuild"));
  else writeFileSync(join(dir, "bin", "esbuild"), body);
}

function fixture({ lock = "{}", pinned = PINNED, stamp, flavors = [[HOST]] } = {}) {
  const base = mkdtempSync(join(tmpdir(), "wprov-"));
  const main = join(base, "main");
  const lockText = JSON.stringify({ packages: { [`node_modules/@esbuild/${HOST}`]: { version: pinned } }, x: lock });
  mkdirSync(join(main, "node_modules", "left-pad"), { recursive: true });
  mkdirSync(join(main, "node_modules", "esbuild"), { recursive: true });
  writeFileSync(join(main, "node_modules", "left-pad", "index.js"), "1");
  writeFileSync(join(main, "node_modules", "esbuild", "package.json"), "{}");
  writeFileSync(join(main, "package-lock.json"), lockText);
  const sha = createHash("sha256").update(lockText).digest("hex");
  writeFileSync(join(main, "node_modules", ".cezar-install-stamp"), stamp ?? sha);
  for (const [plat, body] of flavors) flavor(join(main, "node_modules"), plat, body);
  git(main, ["init", "-q"]);
  git(main, ["add", "package-lock.json"]);
  git(main, ["commit", "-qm", "init"]);
  const wt = join(base, "wt");
  git(main, ["worktree", "add", "-q", wt]);
  return { base, main, wt, nm: join(main, "node_modules") };
}

const provision = (f) => run("bash", [SCRIPT], f.wt);
const esb = (dir) => existsSync(join(dir, "@esbuild")) ? readdirSync(join(dir, "@esbuild")) : [];
const staged = (wt) => readdirSync(join(wt, "tmp")).filter((n) => n.startsWith(".node_modules.provision"));

test("#1583 a lockfile match copies a real tree and leaves main untouched", () => {
  const f = fixture();
  try {
    const before = readdirSync(f.nm).sort();
    const r = provision(f);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(f.wt, "node_modules", "left-pad", "index.js"), "utf8"), "1");
    assert.deepEqual(readdirSync(f.nm).sort(), before);
    assert.equal(existsSync(join(f.wt, "tmp")), true, "#2035 the staging directory is created under tmp/, never at the worktree root");
    assert.deepEqual(staged(f.wt), []);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a foreign flavor in the source is not copied", () => {
  const f = fixture({ flavors: [[HOST], [FOREIGN, "x"]] });
  try {
    const r = provision(f);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(esb(join(f.wt, "node_modules")), [HOST]);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a source whose only esbuild flavor is foreign refuses", () => {
  const f = fixture({ flavors: [[FOREIGN, "x"]] });
  try {
    const r = provision(f);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(HOST));
    assert.equal(existsSync(join(f.wt, "node_modules")), false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

function stubInstall(f, exit) {
  const bin = join(f.base, "stub");
  mkdirSync(bin, { recursive: true });
  const stub = [
    "#!/usr/bin/env bash",
    `echo "$@" > "${f.base}/npm.log"`,
    `echo "cache=\${npm_config_cache:-unset}" > "${f.base}/npm.cache"`,
    "mkdir -p node_modules/installed",
    `exit ${exit}`,
    "",
  ].join("\n");
  writeFileSync(join(bin, "npm"), stub, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH}` };
}

const cachedIn = (f) => readFileSync(join(f.base, "npm.cache"), "utf8").trim();

test("#1583 a lockfile mismatch falls back to the worktree's own install", () => {
  const f = fixture({ stamp: "deadbeef" });
  try {
    const r = run("bash", [SCRIPT], f.wt, { ...stubInstall(f, 0), HOME: join(f.base, "nohome-file") });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /lockfile mismatch.*[0-9a-f]{64}.*deadbeef/);
    assert.match(readFileSync(join(f.base, "npm.log"), "utf8"), /ci/);
    assert.equal(existsSync(join(f.wt, "node_modules", "installed")), true);
    assert.equal(existsSync(join(f.wt, "node_modules", "left-pad")), false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a missing main node_modules falls back to the worktree's own install", () => {
  const f = fixture();
  try {
    rmSync(f.nm, { recursive: true, force: true });
    const r = run("bash", [SCRIPT], f.wt, stubInstall(f, 0));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(join(f.wt, "node_modules", "installed")), true);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a failing own install fails the hook", () => {
  const f = fixture({ stamp: "deadbeef" });
  try {
    const r = run("bash", [SCRIPT], f.wt, stubInstall(f, 1));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /own install failed/);
    assert.equal(existsSync(join(f.wt, "node_modules")), false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#2143 an npm cache npm cannot create is refused in favour of a writable one", { skip: process.getuid?.() === 0 }, () => {
  const f = fixture({ stamp: "deadbeef" });
  const ro = join(f.base, "ro"), home = join(f.base, "rohome"), temp = join(f.base, "temp");
  try {
    for (const dir of [ro, home, temp]) mkdirSync(dir);
    chmodSync(ro, 0o555);
    chmodSync(home, 0o555);
    const r = run("bash", [SCRIPT], f.wt, { ...stubInstall(f, 0), npm_config_cache: join(ro, "cache"), HOME: home, TMPDIR: temp });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(cachedIn(f), `cache=${join(temp, "cezar-npm-cache")}`, "a preset npm cannot create costs the run its cache rather than its install");
    assert.equal(existsSync(join(ro, "cache")), false);
  } finally {
    chmodSync(ro, 0o755);
    chmodSync(home, 0o755);
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("#2143 no writable npm cache anywhere names all three and installs nothing", { skip: process.getuid?.() === 0 }, () => {
  const f = fixture({ stamp: "deadbeef" });
  const ro = join(f.base, "ro");
  try {
    mkdirSync(ro);
    chmodSync(ro, 0o555);
    const r = run("bash", [SCRIPT], f.wt, { ...stubInstall(f, 0), npm_config_cache: join(ro, "cache"), HOME: ro, TMPDIR: ro });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no writable npm cache directory/);
    assert.equal(r.stderr.includes(join(ro, "cache")), true, "the refusal names the preset npm handed the run");
    assert.equal(r.stderr.includes(join(ro, "cezar-npm-cache")), true, "the refusal names the last candidate it tried");
    assert.equal(existsSync(join(f.base, "npm.log")), false, "the install never reached npm");
    assert.equal(existsSync(join(f.wt, "node_modules")), false);
  } finally {
    chmodSync(ro, 0o755);
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("#2143 a working npm cache is honoured, absent or not", () => {
  const f = fixture({ stamp: "deadbeef" });
  try {
    const preset = join(f.base, "preset-cache");
    const r = run("bash", [SCRIPT], f.wt, { ...stubInstall(f, 0), npm_config_cache: preset, HOME: join(f.base, "nohome-dir") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(cachedIn(f), `cache=${preset}`, "npm creates an absent cache itself, so a working preset is kept and not swapped for another");
    assert.equal(existsSync(preset), true);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#2143 no preset and a writable HOME leaves npm's own cache alone", () => {
  const f = fixture({ stamp: "deadbeef" });
  try {
    const home = join(f.base, "home");
    mkdirSync(home);
    const r = run("bash", [SCRIPT], f.wt, { ...stubInstall(f, 0), npm_config_cache: "", HOME: home, TMPDIR: join(f.base, "temp") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(cachedIn(f), "cache=unset", "a preset nothing supplied is npm's own business, so a .npmrc cache setting still gets its say");
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a copy missing a locked package refuses and installs nothing", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.nm, ".package-lock.json"), JSON.stringify({ packages: { "node_modules/left-pad": {}, "node_modules/gone": {} } }));
    const r = provision(f);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /incomplete/);
    assert.match(r.stderr, /node_modules\/gone/);
    assert.equal(existsSync(join(f.wt, "node_modules")), false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a complete copy passes the locked-package check", () => {
  const f = fixture();
  try {
    writeFileSync(join(f.nm, ".package-lock.json"), JSON.stringify({ packages: { "node_modules/left-pad": {}, [`node_modules/@esbuild/${FOREIGN}`]: {} } }));
    const r = provision(f);
    assert.equal(r.status, 0, r.stderr);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a binary of the wrong identity refuses", () => {
  const macho = Buffer.concat([Buffer.from("cffaedfe0c000001", "hex"), Buffer.alloc(32)]);
  const f = fixture({ flavors: [[HOST, OS === "darwin" ? Buffer.alloc(40) : macho]] });
  try {
    const r = provision(f);
    assert.notEqual(r.status, 0);
    assert.equal(existsSync(join(f.wt, "node_modules")), false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a binary whose version differs from the lockfile pin refuses", () => {
  const f = fixture({ pinned: "0.0.1" });
  try {
    const r = provision(f);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /pins 0\.0\.1/);
    assert.equal(existsSync(join(f.wt, "node_modules")), false);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("#1583 a re-run is a no-op and a stale half copy is cleaned up", () => {
  const f = fixture();
  try {
    mkdirSync(join(f.wt, "tmp", ".node_modules.provision.stale", "nm"), { recursive: true });
    assert.equal(provision(f).status, 0);
    writeFileSync(join(f.wt, "node_modules", "marker"), "m");
    const r = provision(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /already present/);
    assert.equal(existsSync(join(f.wt, "node_modules", "marker")), true);
    assert.deepEqual(staged(f.wt), []);
  } finally { rmSync(f.base, { recursive: true, force: true }); }
});

test("install_lifecycle removes the eager hook, keeps unrelated entries and keys, and is idempotent", () => {
  const target = mkdtempSync(join(tmpdir(), "wprov-setup-"));
  try {
    mkdirSync(join(target, ".ai", "cezar"), { recursive: true });
    const cfg = join(target, ".ai", "cezar", "config.json");
    const other = { id: "x", name: "other", command: "true", timeoutSeconds: 5 };
    const old = { id: "6f1d6c1e-5a1b-4c64-9d0e-3f2b7a9c4e10", name: "provision-node-modules", command: "bash bin/lib/worktreeprovision.sh", timeoutSeconds: 600 };
    writeFileSync(cfg, JSON.stringify({ defaultRunner: "pi", worktreeLifecycle: { afterCreate: [old, other], beforeRemove: [] } }));
    const sh = `TARGET=${target}; . ${SETUP}; lifecycle_registered && echo before; install_lifecycle; install_lifecycle; lifecycle_registered || echo after`;
    const r = run("bash", ["-c", sh], target);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /before\nafter/);
    const c = JSON.parse(readFileSync(cfg, "utf8"));
    assert.equal(c.defaultRunner, "pi");
    assert.deepEqual(c.worktreeLifecycle.afterCreate.map((e) => e.name), ["other"]);
  } finally { rmSync(target, { recursive: true, force: true }); }
});

test("install_lifecycle on a target with no config creates nothing, and check_lifecycle passes", () => {
  const target = mkdtempSync(join(tmpdir(), "wprov-setup-"));
  try {
    const sh = `TARGET=${target}; rep() { echo "$1 $2"; }; . ${SETUP}; install_lifecycle; check_lifecycle`;
    const r = run("bash", ["-c", sh], target);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^ok lifecycle/);
    assert.equal(existsSync(join(target, ".ai", "cezar", "config.json")), false);
  } finally { rmSync(target, { recursive: true, force: true }); }
});
