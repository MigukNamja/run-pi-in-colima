import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "./cezarenv.mjs";
import { inRepo } from "../.github/scripts/suite-tmpdir.mjs";
import { cpTree } from "../harness/lib/cptree.mjs";

const GATE = "vito/cezar/cezar-gate.sh";

const resolveFrom = (env) => spawnSync(process.execPath, [".github/scripts/suite-tmpdir.mjs", "--resolve"], { encoding: "utf8", env });

test("the resolver CLI with TMPDIR unset prints a directory outside every repo and logs its choice", () => {
  const env = { ...process.env };
  delete env.TMPDIR;
  const r = resolveFrom(env);
  assert.equal(r.status, 0, r.stderr);
  const dir = r.stdout.split("\n")[0];
  assert.ok(existsSync(dir));
  assert.equal(inRepo(dir), false, dir);
  assert.match(r.stderr, /suite-tmpdir: chosen /);
});

test("resolve_tmpdir appends the decision log to the ignored tmp/gate-scratch.log and leaves a repo without that ignore untouched", () => {
  const root = mkdtempSync(join(tmpdir(), "vltmp-log-"));
  try {
    spawnSync("git", ["init", "-q"], { cwd: root });
    writeFileSync(join(root, ".gitignore"), "tmp/\n");
    const env = { ...process.env };
    delete env.TMPDIR;
    const sh = `source .github/scripts/verifylocallib/tmpdir.sh; VL_DIR=$PWD/.github/scripts; ROOT=${root}; resolve_tmpdir; echo "$TMPDIR|$GIT_CEILING_DIRECTORIES"`;
    const r = spawnSync("bash", ["-c", sh], { encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(root, "tmp/gate-scratch.log"), "utf8"), /suite-tmpdir: chosen /);
    assert.match(r.stdout, /^[^|]+\|\n$/);
    const bare = mkdtempSync(join(tmpdir(), "vltmp-bare-"));
    spawnSync("git", ["init", "-q"], { cwd: bare });
    const r2 = spawnSync("bash", ["-c", sh.replace(root, bare)], { encoding: "utf8", env });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(existsSync(join(bare, "tmp")), false);
    assert.match(r2.stderr, /suite-tmpdir: chosen /);
    rmSync(bare, { recursive: true, force: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify-local with TMPDIR unset exports an executable roomy TMPDIR to its steps", () => {
  const env = { ...process.env };
  delete env.TMPDIR;
  const r = spawnSync("bash", ["-c", 'source .github/scripts/verifylocallib/tmpdir.sh; VL_DIR=.github/scripts; ROOT=$PWD; resolve_tmpdir && echo "$TMPDIR"'], { encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(r.stdout.trim()), r.stdout);
});

test("verify-local exits 75 and writes the marker when the resolver finds nowhere that can run programs and writes the marker", () => {
  const root = mkdtempSync(join(tmpdir(), "vltmp-"));
  try {
    spawnSync("git", ["init", "-q"], { cwd: root });
    cpTree(".github/scripts", join(root, ".github/scripts"));
    writeFileSync(join(root, ".github/scripts/suite-tmpdir.mjs"), "process.exit(75);\n");
    const r = spawnSync("bash", [".github/scripts/verify-local.sh", "--only", "soft"], { cwd: root, encoding: "utf8", env: process.env });
    assert.equal(r.status, 75, r.stdout + r.stderr);
    assert.match(r.stderr, /ENVIRONMENT FAILURE/);
    assert.ok(existsSync(join(root, "tmp/environment-failure")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function gateFixture() {
  const root = mkdtempSync(join(tmpdir(), "vltmp-gate-"));
  mkdirSync(join(root, "vito/cezar"), { recursive: true });
  mkdirSync(join(root, "tmp"));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, ".github/scripts"), { recursive: true });
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), 'if [ "$1" = --list ]; then echo suite; echo health; exit 0; fi\n');
  cpTree(GATE, join(root, GATE));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x" } }));
  return root;
}

const gateEnv = (root, extra = {}) => ({ ...cleanEnv(), CEZAR_GATE_TMP: join(root, "scratch"), CEZAR_GATE_TMP_RESOLVED: "", PATH: `${join(root, "bin")}:${process.env.PATH}`, ...extra });

test("wholetree hands the verify run a TMPDIR and turns its exit 75 into the marker", () => {
  const root = gateFixture();
  writeFileSync(join(root, "bin/npm"), '#!/usr/bin/env bash\necho "TMPDIR=$TMPDIR" > "$PWD/tmp/seen"; exit 75\n', { mode: 0o755 });
  const r = spawnSync("bash", [GATE, "wholetree"], { cwd: root, encoding: "utf8", env: gateEnv(root) });
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/seen"), "utf8"), /TMPDIR=.+scratch/);
  assert.ok(existsSync(join(root, "tmp/environment-failure")));
});

test("a nested gate never removes the outer gate's scratch directory", () => {
  const root = gateFixture();
  const outer = mkdtempSync(join(tmpdir(), "vltmp-outer-"));
  writeFileSync(join(root, "bin/npm"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
  const r = spawnSync("bash", [GATE, "wholetree"], { cwd: root, encoding: "utf8", env: gateEnv(root, { CEZAR_GATE_TMP: "", CEZAR_GATE_TMP_RESOLVED: outer }) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(outer));
  rmSync(outer, { recursive: true, force: true });
});

test("resolve_tmpdir exports GIT_CEILING_DIRECTORIES only when the resolver reports it, and netguard keeps it", () => {
  const root = mkdtempSync(join(tmpdir(), "vltmp-ceil-"));
  try {
    mkdirSync(join(root, "s"));
    writeFileSync(join(root, "s/suite-tmpdir.mjs"), 'console.log("/x/tmp");console.log("GIT_CEILING_DIRECTORIES=/the/repo");\n');
    const sh = `source .github/scripts/verifylocallib/tmpdir.sh; VL_DIR=${root}/s; ROOT=${root}; resolve_tmpdir; echo "$TMPDIR|$GIT_CEILING_DIRECTORIES"`;
    const r = spawnSync("bash", ["-c", sh], { encoding: "utf8", env: process.env });
    assert.equal(r.stdout.trim(), "/x/tmp|/the/repo");
    const g = spawnSync(process.execPath, ["-r", "./harness/lib/netguard.cjs", "-p", "process.env.GIT_CEILING_DIRECTORIES"], { encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: "/the/repo" } });
    assert.equal(g.stdout.trim(), "/the/repo", g.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
