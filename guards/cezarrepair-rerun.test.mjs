import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "./cezarenv.mjs";
import { cpTree } from "../harness/lib/cptree.mjs";

function fixture(gateBody) {
  const root = mkdtempSync(join(tmpdir(), "cezarrepair-"));
  mkdirSync(join(root, "vito/cezar/lib"), { recursive: true });
  mkdirSync(join(root, "tmp"));
  cpTree("vito/cezar/cezar-repair.sh", join(root, "vito/cezar/cezar-repair.sh"));
  cpTree("vito/cezar/lib/gate-common.sh", join(root, "vito/cezar/lib/gate-common.sh"));
  writeFileSync(join(root, "gate.sh"), gateBody);
  for (const a of [["init", "-q"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]]) spawnSync("git", a, { cwd: root });
  return root;
}

function run(root, cmd, env = {}) {
  return spawnSync("bash", ["vito/cezar/cezar-repair.sh", cmd], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_ROOT: root, CEZAR_REPAIR_GATE: join(root, "gate.sh"), ...env } });
}

function failed(root, step) {
  writeFileSync(join(root, `tmp/gate-failure.${step}.txt`), `step=${step}\nexit=1\nkind=finding\nreason=x\n`);
}

test("a no-diff repair passes when the failed gate re-runs green after the cleanup", () => {
  const root = fixture('echo "$1" > "$PWD/tmp/reran"; exit 0\n');
  run(root, "snapshot");
  failed(root, "coverage-capture");
  const r = run(root, "progress");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, "tmp/reran"), "utf8").trim(), "coverage-capture");
});

test("a no-diff repair whose failed gate still fails stops", () => {
  const root = fixture("exit 1\n");
  run(root, "snapshot");
  failed(root, "wholetree");
  assert.equal(run(root, "progress").status, 1);
});

test("a no-diff repair with no failure record is indeterminate, not failed, and re-runs nothing", () => {
  const root = fixture('touch "$PWD/tmp/reran"; exit 0\n');
  run(root, "snapshot");
  const r = run(root, "progress");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /no gate recorded a failure/);
  assert.ok(existsSync(join(root, "tmp/repair-indeterminate")));
  assert.ok(!existsSync(join(root, "tmp/reran")));
});

test("indeterminate holds only for a timeout-only refusal after an evidence-free no-diff repair", () => {
  const root = fixture("exit 0\n");
  assert.equal(run(root, "indeterminate").status, 1);
  run(root, "snapshot");
  run(root, "progress");
  assert.equal(run(root, "indeterminate").status, 1);
  writeFileSync(join(root, "tmp/push-out.txt"), "not ok 1\n  failureType: 'testTimeoutFailure'\n  error: 'test timed out after 120000ms'\n");
  assert.equal(run(root, "indeterminate").status, 0);
  writeFileSync(join(root, "tmp/push-out.txt"), "test timed out after 120000ms\n  failureType: 'testCodeFailure'\n");
  assert.equal(run(root, "indeterminate").status, 1);
});

test("a snapshot clears an earlier indeterminate marker", () => {
  const root = fixture("exit 0\n");
  run(root, "snapshot");
  run(root, "progress");
  run(root, "snapshot");
  assert.ok(!existsSync(join(root, "tmp/repair-indeterminate")));
});

test("exhausted repairs route through the indeterminate check to infraabandoned", () => {
  const y = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
  for (const e of ["repairs.exhausted, to: repairstarved", "repairstarved.pass, to: infraabandoned", "repairstarved.fail, to: abandoned"]) assert.ok(y.includes(e), e);
});

test("the implement prompt states the trusted-gate two-phase rule", () => {
  const y = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
  const node = y.split("  - id: implement\n")[1].split("\n  - id:")[0];
  assert.match(node, /Never make one import, source or name a file that your own change adds\. Land the new module first/);
});
