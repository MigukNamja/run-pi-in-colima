import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "./cezarenv.mjs";
import { cpTree } from "../harness/lib/cptree.mjs";
import { resolveExecBase } from "../.github/scripts/suite-tmpdir.mjs";

const GATE = "vito/cezar/cezar-gate.sh";
const noexecTmp = (dir) => !dir.startsWith("/tmp");

test("resolveExecBase skips a candidate that cannot execute and one that is too small", () => {
  const got = resolveExecBase({ candidates: ["/tmp", "/small", "/good"], probe: noexecTmp, free: (d) => (d === "/small" ? 1 : 1e9), minKb: 100 });
  assert.equal(got, "/good");
});

test("resolveExecBase fails closed with null when nothing passes", () => {
  assert.equal(resolveExecBase({ candidates: ["/tmp", "/x"], probe: () => false }), null);
});

test("verify-local with TMPDIR unset exports an executable roomy TMPDIR to its steps", () => {
  const env = { ...process.env };
  delete env.TMPDIR;
  const r = spawnSync("bash", ["-c", 'source .github/scripts/verifylocallib/tmpdir.sh; VL_DIR=.github/scripts; ROOT=$PWD; resolve_tmpdir && echo "$TMPDIR"'], { encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(r.stdout.trim()), r.stdout);
});

test("verify-local with no usable temp directory exits 75 and writes the marker", () => {
  const root = mkdtempSync(join(tmpdir(), "vltmp-"));
  try {
    spawnSync("git", ["init", "-q"], { cwd: root });
    cpTree(".github/scripts", join(root, ".github/scripts"));
    const r = spawnSync("bash", [".github/scripts/verify-local.sh", "--only", "soft"], { cwd: root, encoding: "utf8", env: { ...process.env, VERIFY_TMP_MIN_KB: "999999999999999" } });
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
