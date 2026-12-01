import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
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

test("a no-diff repair with no failure record stops without re-running anything", () => {
  const root = fixture('touch "$PWD/tmp/reran"; exit 0\n');
  run(root, "snapshot");
  assert.equal(run(root, "progress").status, 1);
});

test("the implement prompt states the trusted-gate two-phase rule", () => {
  const y = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
  const node = y.split("  - id: implement\n")[1].split("\n  - id:")[0];
  assert.match(node, /Never make one import, source or name a file that your own change adds\. Land the new module first/);
});
