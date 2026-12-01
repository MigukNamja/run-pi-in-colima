import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "./cezarenv.mjs";
import { cpTree } from "../harness/lib/cptree.mjs";

function fixture(verifyBody) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-"));
  mkdirSync(join(root, "vito/cezar"), { recursive: true });
  mkdirSync(join(root, ".github/scripts"), { recursive: true });
  mkdirSync(join(root, "tmp"));
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x" } }));
  writeFileSync(join(root, "tmp/fork.sha"), "abc\n");
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), verifyBody);
  return root;
}

function scoped(root, env = {}) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "scoped"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "gate-scratch"), CEZAR_GATE_TMP_RESOLVED: "", ...env } });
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

test("an unwritable gate directory refuses loudly with exit 2 and runs no step", () => {
  const root = fixture(LIST + 'touch "$PWD/tmp/step-ran"; exit 0\n');
  writeFileSync(join(root, "blocker"), "");
  const r = scoped(root, { CEZAR_GATE_TMP: join(root, "blocker/dir") });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /CEZAR_GATE_TMP=.* is not writable/);
  assert.ok(!existsSync(join(root, "tmp/step-ran")));
  assert.ok(marker(root));
});

test("an unwritable HOME falls back to TMPDIR outside the worktree and runs the steps there", () => {
  const root = fixture(LIST + 'echo "$TMPDIR" > "$PWD/tmp/seen.txt"; exit 0\n');
  writeFileSync(join(root, "blocker"), "");
  const scratch = mkdtempSync(join(tmpdir(), "cezargate-fb-"));
  const r = scoped(root, { CEZAR_GATE_TMP: "", XDG_CACHE_HOME: "", HOME: join(root, "blocker"), TMPDIR: scratch });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(readFileSync(join(root, "tmp/seen.txt"), "utf8").startsWith(scratch));
});

test("a TMPDIR inside the worktree is never chosen as the gate directory", () => {
  const root = fixture(LIST + 'echo "$TMPDIR" > "$PWD/tmp/seen.txt"; exit 0\n');
  const inside = join(root, "tmp/gate-tmp");
  const r = scoped(root, { CEZAR_GATE_TMP: "", XDG_CACHE_HOME: "", HOME: join(root, "blocker"), TMPDIR: inside });
  assert.ok(!existsSync(join(inside, "cezar-gate")), r.stdout + r.stderr);
});

test("no writable candidate refuses with exit 2 and runs no step", () => {
  const root = fixture(LIST + 'touch "$PWD/tmp/step-ran"; exit 0\n');
  writeFileSync(join(root, "blocker"), "");
  const bad = join(root, "blocker");
  const r = scoped(root, { CEZAR_GATE_TMP: "", XDG_CACHE_HOME: "", HOME: bad, TMPDIR: bad, CEZAR_GATE_STATE_TMP: bad });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /no writable scratch directory/);
  assert.match(r.stderr, /blocker/);
  assert.ok(!existsSync(join(root, "tmp/step-ran")));
  assert.ok(marker(root));
});

test("CEZAR_GATE_STATE_TMP is the last candidate and CEZAR_GATE_TMP still wins over it", () => {
  const root = fixture(LIST + 'echo "$TMPDIR" > "$PWD/tmp/seen.txt"; exit 0\n');
  writeFileSync(join(root, "blocker"), "");
  const bad = join(root, "blocker");
  const state = mkdtempSync(join(tmpdir(), "cezargate-state-"));
  const off = { CEZAR_GATE_TMP: "", XDG_CACHE_HOME: "", HOME: bad, TMPDIR: bad, CEZAR_GATE_STATE_TMP: state };
  assert.equal(scoped(root, off).status, 0);
  assert.ok(readFileSync(join(root, "tmp/seen.txt"), "utf8").startsWith(state));
  const win = mkdtempSync(join(tmpdir(), "cezargate-win-"));
  assert.equal(scoped(root, { ...off, CEZAR_GATE_TMP: win }).status, 0);
  assert.ok(readFileSync(join(root, "tmp/seen.txt"), "utf8").startsWith(win));
});

test("with nothing set the last candidate is still /state/tmp", () => {
  const src = readFileSync("vito/cezar/cezar-gate.sh", "utf8");
  assert.ok(src.includes('"${CEZAR_GATE_STATE_TMP:-/state/tmp}/cezar-gate/$name"; do'));
});

test("with no writable cache and a /tmp below the free-space floor the gate refuses naming CEZAR_GATE_TMP", () => {
  const root = fixture(LIST + 'touch "$PWD/tmp/step-ran"; exit 0\n');
  writeFileSync(join(root, "blocker"), "");
  const r = scoped(root, { CEZAR_GATE_TMP: "", XDG_CACHE_HOME: "", HOME: join(root, "blocker"), TMPDIR: "", CEZAR_GATE_MIN_KB: "999999999999" });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /CEZAR_GATE_TMP/);
  assert.ok(!existsSync(join(root, "tmp/step-ran")));
  assert.ok(marker(root));
});

test("an automatically chosen scratch directory is removed on exit", () => {
  const root = fixture(LIST + "exit 0\n");
  const cache = mkdtempSync(join(tmpdir(), "cezargate-xdg-"));
  const r = scoped(root, { CEZAR_GATE_TMP: "", XDG_CACHE_HOME: cache });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!existsSync(join(cache, "cezar-gate", root.split("/").pop())));
});

test("the gate logs the df of every scratch candidate and the chosen directory to tmp/gate-scratch.log", () => {
  const root = fixture(LIST + "exit 0\n");
  scoped(root);
  const log = readFileSync(join(root, "tmp/gate-scratch.log"), "utf8");
  assert.match(log, /gate scratch chose/);
  assert.match(log, /chosen=.*gate-scratch/);
  assert.match(log, /TMPDIR=.*HOME=/);
});

const WHOLE_LIST = 'if [ "$1" = --list ]; then echo suite; echo health; exit 0; fi\n';

function wholetree(root, env = {}) {
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), WHOLE_LIST);
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "wholetree"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "gate-scratch"), CEZAR_GATE_TMP_RESOLVED: "", PATH: `${join(root, "bin")}:${process.env.PATH}`, ...env } });
}

function npmStub(root, body) {
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/npm"), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

test("an ENOSPC whole-tree failure exits 75 with the marker set", () => {
  const root = fixture(LIST);
  npmStub(root, 'echo "ENOSPC: no space left on device, write"; exit 1');
  const r = wholetree(root, fullDisk(root));
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /ENVIRONMENT FAILURE/);
  assert.ok(marker(root));
});

test("a whole-tree failure on a healthy disk is not an environment failure", () => {
  const root = fixture(LIST);
  npmStub(root, 'echo "ENOSPC: no space left on device, write"; exit 1');
  const r = wholetree(root);
  assert.notEqual(r.status, 75, r.stdout + r.stderr);
  assert.ok(!marker(root));
});

test("afk-ticket sends wholetree.fail and covcapture.fail through the marker check before repairs", () => {
  const y = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
  assert.match(y, /from: wholetree\.fail, to: gateenv/);
  assert.match(y, /from: covcapture\.fail, to: gateenv/);
  assert.match(y, /from: gateenv\.pass, to: environment/);
  assert.match(y, /from: gateenv\.fail, to: repairs/);
});

test("the whole-tree and coverage nodes keep the head of long failure output", () => {
  const y = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
  for (const id of ["wholetree", "covcapture"]) {
    const cmd = y.split(`  - id: ${id}\n`)[1].split("\n  - id:")[0];
    assert.match(cmd, /head -n/);
  }
});

const DEADLINE = 'echo "ok 1 - a"; echo "ok 2 - b"; echo "   FAIL host — exceeded 180s — node --test"; exit 1\n';

test("a domain killed at its deadline exits 75, names the domain and the missing baseline comparison, and keeps the marker", () => {
  const root = fixture(LIST + DEADLINE);
  const r = scoped(root);
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /ENVIRONMENT FAILURE/);
  assert.match(r.stderr, /domain host was killed at its 180s deadline after 2 tests completed/);
  assert.match(r.stderr, /baseline comparison was not possible/);
  assert.match(readFileSync(join(root, "tmp/environment-failure"), "utf8"), /suite-deadline/);
});

test("a deadline kill is not repaired even when partial failing titles are in the baseline", () => {
  const root = fixture(LIST + 'echo "not ok 1 - known"; ' + DEADLINE);
  writeFileSync(join(root, "tmp/suite-baseline.txt"), "not ok 1 - known\n");
  assert.equal(scoped(root).status, 75);
  assert.ok(marker(root));
});

test("a whole-tree deadline kill exits 75 with the marker set", () => {
  const root = fixture(LIST);
  npmStub(root, 'echo "   FAIL host — exceeded 180s — node --test"; exit 1');
  const r = wholetree(root);
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.ok(marker(root));
});
