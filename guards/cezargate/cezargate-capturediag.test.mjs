import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

function fixture(suiteGuard) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-diag-"));
  for (const d of ["vito/cezar/lib", ".github/scripts", "tmp", "afk-run/src/afksync", "harness/lib"]) mkdirSync(join(root, d), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "afk-run/src/afksync/afksync-suitecfg.mjs"), 'export const COVERAGE_CAPTURE_GLOBS = ["x.test.mjs"];\n');
  writeFileSync(join(root, ".github/scripts/suite-guard.mjs"), suiteGuard);
  writeFileSync(join(root, ".github/scripts/suite-log-verdict.sh"), "exit 0\n");
  writeFileSync(join(root, "harness/lib/v8tolcov.mjs"), 'import { writeFileSync } from "node:fs";\nwriteFileSync("coverage/js-lcov.info", "TN:\\n");\n');
  spawnSync("git", ["init", "-q"], { cwd: root });
  spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "c"], { cwd: root });
  return root;
}

function capture(root, env = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "cezargate-diagscratch-"));
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "coverage-capture"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP_RESOLVED: "", CEZAR_GATE_TMP: scratch, ...env } });
}

const say = (s) => `process.stdout.write(${JSON.stringify(s)});\n`;

test("a suite killed by a signal is recorded with the signal, no timeout and a missing TAP summary", () => {
  const root = fixture(say("ok 1 - a\nnot ok 2 - b\n# Subtest: last one\n") + 'process.kill(process.pid, "SIGKILL");\n');
  const r = capture(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /exit=137 signal=KILL .*tap_summary=missing/);
  assert.match(r.stdout, /timeouts_fired=none seen/);
  assert.match(r.stdout, /last_started=last one/);
  assert.match(r.stdout, /peak_tree_rss=/);
  assert.match(readFileSync(join(root, "tmp/capture-diagnosis.txt"), "utf8"), /signal=KILL/);
});

test("a suite that times out names the timeout that fired and its configured value", () => {
  const root = fixture(say("not ok 1 - slow\n  ---\n  failureType: 'testTimeoutFailure'\n  error: 'test timed out after 5000ms'\n  ...\n") + "process.exit(1);\n");
  const r = capture(root, { SUITE_TEST_TIMEOUT_MS: "5000" });
  assert.match(r.stdout, /exit=1 signal=none/);
  assert.match(r.stdout, /per_test_timeout=5000ms timeouts_fired=1x test timed out after 5000ms/);
  assert.match(r.stdout, /cancelled=slow/);
});

test("a suite that cancels tests lists the cancelled titles and records no timeout", () => {
  const root = fixture(say("not ok 1 - child a\n  ---\n  failureType: 'cancelledByParent'\n  ...\nnot ok 2 - child b\n  ---\n  failureType: 'cancelledByParent'\n  ...\n") + "process.exit(1);\n");
  const r = capture(root);
  assert.match(r.stdout, /timeouts_fired=none seen/);
  assert.match(r.stdout, /cancelled=child a;child b/);
  assert.match(r.stdout, /did not complete/);
});

test("a pass after an earlier failure is labelled flaky", () => {
  const root = fixture(say("ok 1 - a\n1..1\n# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# cancelled 0\n"));
  mkdirSync(join(root, "tmp"), { recursive: true });
  writeFileSync(join(root, "tmp/gate-failure.coverage-capture.txt"), "step=coverage-capture\nexit=1\nkind=finding\nreason=boom\n");
  const r = capture(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /FLAKY: passed after an earlier failure \(boom\)/);
  const clean = capture(fixture(say("ok 1 - a\n1..1\n# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# cancelled 0\n")));
  assert.doesNotMatch(clean.stdout, /FLAKY/);
});
