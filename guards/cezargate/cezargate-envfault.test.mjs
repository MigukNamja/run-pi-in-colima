import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

function fixture(verifyBody) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-env-"));
  for (const d of ["vito/cezar/lib", ".github/scripts", "tmp"]) mkdirSync(join(root, d), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x" } }));
  writeFileSync(join(root, "tmp/fork.sha"), "abc\n");
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), verifyBody);
  return root;
}

function scoped(root, env = {}) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "scoped"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "gate-scratch"), CEZAR_GATE_TMP_RESOLVED: "", ...env } });
}

function marker(root) {
  return existsSync(join(root, "tmp/environment-failure"));
}

const LIST = 'if [ "$1" = --list ]; then echo lint; exit 0; fi\n';

const flood = (n) => `for i in $(seq ${n}); do echo "Error: ENOSPC: no space left on device, write /x/$i"; done; exit 1\n`;

test("a flood of ENOSPC error lines exits 75 even when the probe finds the disk not full", () => {
  const root = fixture(LIST + flood(50));
  const r = scoped(root);
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/environment-failure"), "utf8"), /enospc: matches=50 probe=no/);
});

test("three ENOSPC lines on a healthy disk stay a finding", () => {
  const root = fixture(LIST + flood(3));
  const r = scoped(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(!marker(root));
});

test("fifty TAP title lines naming ENOSPC stay a finding", () => {
  const root = fixture(LIST + 'for i in $(seq 50); do echo "not ok $i - ENOSPC no space left on device"; done; exit 1\n');
  writeFileSync(join(root, "tmp/suite-baseline.txt"), "");
  const r = scoped(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(!marker(root));
});

const DENIED = LIST + 'echo "bash: $TMPDIR/pushgate-bin/gitleaks: Permission denied"; exit 1\n';

test("Permission denied under a scratch path with a noexec scratch exits 75 with the marker", () => {
  const root = fixture(DENIED.replace("exit 1", 'touch "$PWD/noexec-now"; exit 1'));
  const r = scoped(root, { CEZAR_GATE_EXEC_FAILFILE: join(root, "noexec-now") });
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /ENVIRONMENT FAILURE.*noexec/);
  assert.match(readFileSync(join(root, "tmp/environment-failure"), "utf8"), /noexec: matches=1/);
});

test("Permission denied under an exec-capable scratch stays a finding", () => {
  const r = scoped(fixture(DENIED));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /step lint failed/);
});

test("a noexec scratch is refused up front with exit 75 and the marker, running no step", () => {
  const root = fixture(LIST + 'touch "$PWD/tmp/step-ran"; exit 0\n');
  const r = scoped(root, { CEZAR_GATE_EXEC_PROBE: "fail" });
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.match(r.stderr, /cannot execute files/);
  assert.ok(marker(root));
  assert.ok(!existsSync(join(root, "tmp/step-ran")));
});

test("gate_errored matches a noexec abort so no repair session starts", () => {
  const root = fixture(DENIED.replace("exit 1", 'touch "$PWD/noexec-now"; exit 1'));
  scoped(root, { CEZAR_GATE_EXEC_FAILFILE: join(root, "noexec-now") });
  const r = spawnSync("bash", ["vito/cezar/cezar-gate.sh", "errored"], { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("scoped never runs the suite step; wholetree runs the one full suite", () => {
  const root = fixture('if [ "$1" = --list ]; then echo suite; echo lint; exit 0; fi\necho "$@" >> "$PWD/ran"; exit 0\n');
  assert.equal(scoped(root).status, 0);
  const ran = readFileSync(join(root, "ran"), "utf8");
  assert.match(ran, /--only lint/);
  assert.doesNotMatch(ran, /--only suite/);
});
