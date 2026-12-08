import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "./cezarenv.mjs";
import { cpTree } from "../harness/lib/cptree.mjs";

function repo() {
  const root = mkdtempSync(join(tmpdir(), "cezarrepair-"));
  mkdirSync(join(root, "vito/cezar"), { recursive: true });
  mkdirSync(join(root, "tmp"));
  for (const f of ["cezar-repair.sh", "cezar-gate.sh", "lib/gate-common.sh", "lib/gate-preflight.sh", "lib/gate-env.sh", "lib/gate-slots.sh", "lib/gate-lazybase.sh", "lib/gate-load.sh"]) cpTree(`vito/cezar/${f}`, join(root, "vito/cezar", f));
  const sh = (c) => spawnSync("bash", ["-c", c], { cwd: root, encoding: "utf8", env: cleanEnv() });
  sh("git init -q && git config user.email a@b && git config user.name n && echo a > f && git add f && git commit -qm one");
  return { root, sh };
}

const repair = (root, mode) => spawnSync("bash", ["vito/cezar/cezar-repair.sh", mode], { cwd: root, encoding: "utf8", env: cleanEnv() });

test("a repair that changes nothing and has a failing gate on record fails the progress check", () => {
  const { root } = repo();
  writeFileSync(join(root, "tmp/gate-failure.suite.txt"), "step=suite\nexit=1\nkind=finding\nreason=x\n");
  assert.equal(repair(root, "snapshot").status, 0);
  const r = repair(root, "progress");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no diff/);
});

test("an amended commit with a different tree passes the progress check", () => {
  const { root, sh } = repo();
  repair(root, "snapshot");
  sh("echo b > f && git commit -qa --amend --no-edit");
  assert.equal(repair(root, "progress").status, 0);
});

test("context prints the mount fingerprint and failure signatures bucketed by count", () => {
  const { root } = repo();
  writeFileSync(join(root, "tmp/wholetree-out.txt"), "not ok 3 - a\nnot ok 4 - a\nError: EACCES /x/y/z.mjs\n");
  const r = repair(root, "context");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /environment fingerprint/);
  assert.match(r.stdout, /2 not ok N - a/);
  assert.match(r.stdout, /EACCES <path>/);
});

test("suite-baseline runs the whole-tree command and records its failing titles", () => {
  const { root, sh } = repo();
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/npm"), '#!/bin/sh\necho "CI=$CI args=$*"\necho "ok 1 - a"\necho "not ok 2 - b"\nexit 1\n', { mode: 0o755 });
  const r = spawnSync("bash", ["vito/cezar/cezar-gate.sh", "suite-baseline"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), PATH: `${join(root, "bin")}:${process.env.PATH}`, CEZAR_GATE_TMP: join(root, "scratch"), CEZAR_GATE_TMP_RESOLVED: "" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/baseline-out.txt"), "utf8"), /CI=true args=run verify -- --all --strict/);
  assert.equal(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), "not ok 2 - b\n");
  assert.ok(sh);
});

test("suite-baseline exits 2 when the runner printed no TAP lines", () => {
  const { root } = repo();
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/npm"), "#!/bin/sh\necho boom\nexit 1\n", { mode: 0o755 });
  const r = spawnSync("bash", ["vito/cezar/cezar-gate.sh", "suite-baseline"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), PATH: `${join(root, "bin")}:${process.env.PATH}`, CEZAR_GATE_TMP: join(root, "scratch"), CEZAR_GATE_TMP_RESOLVED: "" } });
  assert.equal(r.status, 2);
});
