import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "./cezarenv.mjs";
import { cpTree } from "../harness/lib/cptree.mjs";

function fixture(suiteGuard) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-cap-"));
  for (const d of ["vito/cezar/lib", ".github/scripts", "tmp", "afk-run/src/afksync"]) mkdirSync(join(root, d), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "afk-run/src/afksync/afksync-suitecfg.mjs"), 'export const COVERAGE_CAPTURE_GLOBS = ["x.test.mjs"];\n');
  writeFileSync(join(root, ".github/scripts/suite-guard.mjs"), suiteGuard);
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

test("coverage-capture, run_step and run_whole all take their env from gate_suite_env", () => {
  const src = readFileSync("vito/cezar/cezar-gate.sh", "utf8");
  assert.equal(src.split("gate_suite_env ").length - 1, 3);
  assert.ok(!/env -u CEZAR_ROOT/.test(src.replace(/gate_suite_env\(\) \{[^}]*\}/, "")));
});
