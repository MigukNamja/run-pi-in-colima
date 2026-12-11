import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

const LIBS = ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"];
const yaml = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
const node = (id) => yaml.split(/^ {2}- id: /m).find((b) => b.startsWith(id + "\n"));

function fixture(steps, verifyBody) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-failed-"));
  for (const d of ["vito/cezar/lib", ".github/scripts", "tmp"]) mkdirSync(join(root, d), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of LIBS) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x" } }));
  writeFileSync(join(root, "tmp/fork.sha"), "abc\n");
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  writeFileSync(join(root, "loadavg"), "0.10 0.10 0.10 1/100 1\n");
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), `if [ "$1" = --list ]; then printf '%s\\n' ${steps}; exit 0; fi\n${verifyBody}\n`);
  return root;
}

function gate(root, mode) {
  const env = { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "gate-scratch"), CEZAR_GATE_TMP_RESOLVED: "", CEZAR_LOADAVG_FILE: join(root, "loadavg"), CEZAR_PSI_FILE: "/nonexistent", CEZAR_SLOT_CPUS_TOTAL: "2" };
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", mode], { cwd: root, encoding: "utf8", env });
}

const lastLine = (r) => (r.stdout + r.stderr).trimEnd().split("\n").pop();

test("a failing scoped run ends with FAILED naming the gate and the first reason line", () => {
  const root = fixture("lint", 'echo "   new violation: bin/lib/image/test/pimirror is not in the baseline"; exit 1');
  const r = gate(root, "scoped");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(lastLine(r), /^FAILED: scoped — step lint failed: new violation: bin\/lib\/image\/test\/pimirror/);
});

test("a passing scoped run prints no FAILED line", () => {
  const root = fixture("lint", "exit 0");
  const r = gate(root, "scoped");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /FAILED:/);
});

test("the cheap mode runs only the shared cheap steps and ends with FAILED on a finding", () => {
  const root = fixture("prefixgroup filelength ccn health", 'echo "ran $2" >> ran.txt; [ "$2" = prefixgroup ] && { echo "new violation: x"; exit 1; }; exit 0');
  const r = gate(root, "cheap");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(lastLine(r), /^FAILED: cheap — step prefixgroup failed: new violation: x/);
  assert.equal(readFileSync(join(root, "ran.txt"), "utf8"), "ran prefixgroup\nran filelength\nran ccn\n");
});

test("every cheap step is a verify-local step, so scoped runs the same list", () => {
  const steps = readFileSync(".github/scripts/verify-local.sh", "utf8").match(/^STEPS=\((.*)\)$/m)[1].split(" ");
  const cheap = readFileSync("vito/cezar/lib/gate-common.sh", "utf8").match(/^CEZAR_CHEAP_STEPS="(.*)"$/m)[1].split(" ");
  assert.ok(cheap.includes("prefixgroup") && cheap.every((s) => steps.includes(s)));
});

test("the routing checks print one reason line when the answer is no", () => {
  const root = fixture("lint", "exit 0");
  for (const [mode, re] of [["errored", /^not environment: /], ["infra", /^not infra: /]]) {
    const r = gate(root, mode);
    assert.equal(r.status, 1, mode);
    assert.match(r.stdout.trim(), re);
  }
});

test("the routing checks are marked decision in afk-ticket.yaml and the cheap gate precedes review", () => {
  for (const id of ["alreadydone", "envfail", "infrascoped", "infragate", "gateenv", "pushenv"]) assert.match(node(id), /\n {4}decision: true\n/, id);
  assert.match(yaml, /from: implement\.complete, to: cheap/);
  assert.match(yaml, /from: cheap\.pass, to: review/);
  assert.match(yaml, /from: cheap\.fail, to: envfail/);
  assert.match(node("cheap"), /cezar-gate\.sh cheap/);
  assert.match(node("pushenv"), /lib\/ship\.sh push-environment/);
});
