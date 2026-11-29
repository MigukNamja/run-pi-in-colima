import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

function fixture(verifyBody) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-"));
  mkdirSync(join(root, "vito/cezar"), { recursive: true });
  mkdirSync(join(root, ".github/scripts"), { recursive: true });
  mkdirSync(join(root, "tmp"));
  cpSync("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x" } }));
  writeFileSync(join(root, "tmp/fork.sha"), "abc\n");
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), verifyBody);
  return root;
}

function scoped(root, env = {}) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "scoped"], { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });
}

function fullDisk(root) {
  return { CEZAR_GATE_PROBE: join(root, "no-such-dir/probe") };
}

function marker(root) {
  return existsSync(join(root, "tmp/environment-failure"));
}

const LIST = 'if [ "$1" = --list ]; then echo suite; exit 0; fi\n';

test("an ENOSPC suite failure exits 75 with an environment-failure message", () => {
  const root = fixture(LIST + 'echo "domains: ENOSPC: no space left on device, write"; exit 1\n');
  const r = scoped(root, fullDisk(root));
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /ENVIRONMENT FAILURE/);
  assert.ok(marker(root));
});

test("a failing test that prints ENOSPC on a healthy disk exits 1 with no marker", () => {
  const root = fixture(LIST + 'echo "ENOSPC: no space left on device, write"; exit 1\n');
  const r = scoped(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /step suite failed/);
  assert.ok(!marker(root));
});

test("a marker left by an earlier run is cleared by a code failure", () => {
  const root = fixture(LIST + "echo boom; exit 1\n");
  writeFileSync(join(root, "tmp/environment-failure"), "");
  assert.equal(scoped(root).status, 1);
  assert.ok(!marker(root));
});

test("a marker left by an earlier run is cleared by a missing baseline", () => {
  const root = fixture(LIST + "exit 0\n");
  rmSync(join(root, "tmp/step-baseline.txt"));
  writeFileSync(join(root, "tmp/environment-failure"), "");
  assert.equal(scoped(root).status, 2);
  assert.ok(!marker(root));
});

test("a passing run leaves no marker", () => {
  const root = fixture(LIST + "exit 0\n");
  assert.equal(scoped(root).status, 0);
  assert.ok(!marker(root));
});

test("afk-ticket routes scoped.fail through envfail to a distinct end, then scopedfix", () => {
  const y = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
  assert.match(y, /from: scoped\.fail, to: envfail/);
  assert.match(y, /from: envfail\.pass, to: environment/);
  assert.match(y, /from: envfail\.fail, to: scopedfix/);
  assert.match(y, /id: environment\n(?:.*\n)*?    type: end\n    status: failed/);
});

test("an ordinary step failure still exits 1", () => {
  const root = fixture(LIST + "echo boom; exit 1\n");
  const r = scoped(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /step suite failed/);
});

test("the gate points TMPDIR and VERIFY_LOG at one directory outside the worktree", () => {
  const root = fixture(LIST + 'echo "$TMPDIR $VERIFY_LOG" > "$PWD/tmp/seen.txt"; exit 0\n');
  const gateTmp = mkdtempSync(join(tmpdir(), "cezargate-tmp-"));
  const r = scoped(root, { CEZAR_GATE_TMP: gateTmp });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const seen = readFileSync(join(root, "tmp/seen.txt"), "utf8");
  assert.ok(seen.split(" ").every((p) => p.trim().startsWith(gateTmp)), seen);
});

test("the verify TMPDIR lives outside the worktree, so recursive cpSync and tracked-path remapping never see it", () => {
  const root = fixture('if [ "$1" = --list ]; then echo suite; exit 0; fi\nprintf "%s\\n" "$TMPDIR" > "$PWD/seen-tmpdir"; exit 0\n');
  const gateTmp = mkdtempSync(join(tmpdir(), "cezargate-tmp-"));
  const r = scoped(root, { CEZAR_GATE_TMP: gateTmp });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, "seen-tmpdir"), "utf8").trim(), gateTmp);
  assert.ok(!existsSync(join(root, "tmp/gate-tmp")));
});
