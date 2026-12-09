import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

function fixture(suiteGuard) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-cap-"));
  for (const d of ["vito/cezar/lib", ".github/scripts", "tmp", "afk-run/src/afksync"]) mkdirSync(join(root, d), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "afk-run/src/afksync/afksync-suitecfg.mjs"), 'export const COVERAGE_CAPTURE_GLOBS = ["x.test.mjs"];\n');
  writeFileSync(join(root, ".github/scripts/suite-guard.mjs"), suiteGuard);
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "c"], { cwd: root });
  return root;
}

function capture(root, env = {}) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "coverage-capture"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP_RESOLVED: "", ...env } });
}

test("coverage-capture hands the suite the gate's TMPDIR even when TMPDIR is unset", () => {
  const root = fixture('import { writeFileSync } from "node:fs";\nwriteFileSync("seen.txt", process.env.TMPDIR ?? "UNSET");\nprocess.exit(1);\n');
  const scratch = mkdtempSync(join(tmpdir(), "cezargate-capscratch-"));
  const env = { CEZAR_GATE_TMP: scratch };
  capture(root, { ...env, TMPDIR: "" });
  assert.equal(readFileSync(join(root, "seen.txt"), "utf8"), scratch);
});

test("coverage-capture writes its v8 files under the gate's scratch, not TMPDIR or /tmp, and removes them when the run fails", () => {
  const root = fixture('import { writeFileSync } from "node:fs";\nwriteFileSync("seen-v8.txt", process.env.NODE_V8_COVERAGE ?? "UNSET");\nprocess.exit(1);\n');
  const scratch = mkdtempSync(join(tmpdir(), "cezargate-capscratch-"));
  capture(root, { CEZAR_GATE_TMP: scratch, TMPDIR: "" });
  const v8 = readFileSync(join(root, "seen-v8.txt"), "utf8");
  assert.ok(v8.startsWith(`${scratch}/`), v8);
  assert.equal(existsSync(v8), false, `${v8} survived the failed capture`);
});

test("coverage-capture, run_step and run_whole all take their env from gate_suite_env", () => {
  const src = readFileSync("vito/cezar/cezar-gate.sh", "utf8");
  assert.equal(src.split("gate_suite_env ").length - 1, 3);
  assert.ok(!/env -u CEZAR_ROOT/.test(src.replace(/gate_suite_env\(\) \{[^}]*\}/, "")));
});

const CAP_FIXTURE_TAP = (extra) => `process.stdout.write(${JSON.stringify("ok 1 - a\n1..1\n# tests 1\n# pass 1\n# fail 0\n# skipped 0\n" + extra)});\n`;

function fakeLcov(root) {
  mkdirSync(join(root, "harness/lib"), { recursive: true });
  writeFileSync(join(root, "harness/lib/v8tolcov.mjs"), 'import { writeFileSync } from "node:fs";\nwriteFileSync("coverage/js-lcov.info", "TN:\\n");\n');
}

function verdictFixture(suiteGuard, verdict) {
  const root = fixture(suiteGuard);
  writeFileSync(join(root, ".github/scripts/suite-log-verdict.sh"), verdict);
  fakeLcov(root);
  return root;
}

test("coverage-capture refuses a green run the suite verdict refuses (a skipped test)", () => {
  const root = verdictFixture(CAP_FIXTURE_TAP(""), "echo 'suite-log-verdict: a test skipped' >&2; exit 1\n");
  const r = capture(root, { CEZAR_GATE_TMP: mkdtempSync(join(tmpdir(), "cezargate-capscratch-")) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /suite log verdict refused/);
});

test("coverage-capture passes a green run the verdict accepts and writes the lcov", () => {
  const root = verdictFixture(CAP_FIXTURE_TAP(""), "exit 0\n");
  const r = capture(root, { CEZAR_GATE_TMP: mkdtempSync(join(tmpdir(), "cezargate-capscratch-")) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("coverage-capture refuses a suite that moved the repo's HEAD", () => {
  const root = verdictFixture('import { execSync } from "node:child_process";\nexecSync("git config core.bare true");\n' + CAP_FIXTURE_TAP(""), "exit 0\n");
  spawnSync("git", ["init", "-q"], { cwd: root });
  const r = capture(root, { CEZAR_GATE_TMP: mkdtempSync(join(tmpdir(), "cezargate-capscratch-")) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /changed the repo it ran in/);
});

test("coverage-capture runs the suite with CI=true, as the whole-tree run did, so the CI-only tests execute rather than skip", () => {
  const root = verdictFixture('import { writeFileSync } from "node:fs";\nwriteFileSync("seen-ci.txt", process.env.CI ?? "UNSET");\n' + CAP_FIXTURE_TAP(""), "exit 0\n");
  capture(root, { CEZAR_GATE_TMP: mkdtempSync(join(tmpdir(), "cezargate-capscratch-")) });
  assert.equal(readFileSync(join(root, "seen-ci.txt"), "utf8"), "true");
});

test("coverage-capture refuses a killed run whose truncated TAP shows no new failing test", () => {
  const root = verdictFixture('process.stdout.write("ok 1 - a\\nnot ok 2 - old\\n");\nprocess.exit(1);\n', "exit 0\n");
  mkdirSync(join(root, "tmp"), { recursive: true });
  writeFileSync(join(root, "tmp/suite-baseline.txt"), "not ok 2 - old\n");
  const r = capture(root, { CEZAR_GATE_TMP: mkdtempSync(join(tmpdir(), "cezargate-capscratch-")) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /did not complete/);
});

test("coverage-capture tolerates a complete run whose only failures are in the baseline", () => {
  const root = verdictFixture('process.stdout.write("not ok 1 - old\\n1..1\\n# tests 1\\n# pass 0\\n# fail 1\\n# cancelled 0\\n");\nprocess.exit(1);\n', "exit 0\n");
  mkdirSync(join(root, "tmp"), { recursive: true });
  writeFileSync(join(root, "tmp/suite-baseline.txt"), "not ok 1 - old\n");
  const r = capture(root, { CEZAR_GATE_TMP: mkdtempSync(join(tmpdir(), "cezargate-capscratch-")) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("coverage-capture removes the scratch directory it chose, on a green run and on a failed one", () => {
  for (const [guard, status] of [[CAP_FIXTURE_TAP(""), 0], ["process.exit(1);\n", 1]]) {
    const root = verdictFixture(guard, "exit 0\n");
    const state = mkdtempSync(join(tmpdir(), "cezargate-state-"));
    const r = capture(root, { CEZAR_GATE_STATE_TMP: state, CEZAR_GATE_MIN_KB: "1", HOME: "", XDG_CACHE_HOME: "", TMPDIR: "" });
    assert.equal(r.status, status, r.stdout + r.stderr);
    assert.deepEqual(readdirSync(join(state, "cezar-gate")), [], `a capture that exits ${status} left its scratch behind`);
  }
});
