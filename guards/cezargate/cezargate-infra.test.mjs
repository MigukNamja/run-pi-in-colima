import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

function fixture(verifyBody, loadavg) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-infra-"));
  for (const d of ["vito/cezar/lib", ".github/scripts", "tmp"]) mkdirSync(join(root, d), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x" } }));
  writeFileSync(join(root, "tmp/fork.sha"), "abc\n");
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  writeFileSync(join(root, "loadavg"), loadavg);
  writeFileSync(join(root, "counter"), "");
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), `if [ "$1" = --list ]; then echo lint; exit 0; fi\necho x >> "${join(root, "counter")}"\n${verifyBody}\n`);
  return root;
}

function scoped(root, env = {}) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "scoped"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "gate-scratch"), CEZAR_GATE_TMP_RESOLVED: "", CEZAR_LOADAVG_FILE: join(root, "loadavg"), CEZAR_PSI_FILE: "/nonexistent", CEZAR_SLOT_CPUS_TOTAL: "2", CEZAR_INFRA_BACKOFF_SECS: "0", CEZAR_RUN_LOG: join(root, "run.ndjson"), ...env } });
}

const runs = (root) => readFileSync(join(root, "counter"), "utf8").trim().split("\n").filter(Boolean).length;
const TIMEOUT = 'echo "   FAIL host — exceeded 180s — node --test"; exit 1';
const BUSY = "8.00 8.00 8.00 1/100 1\n";
const IDLE = "0.10 0.10 0.10 1/100 1\n";

test("a load timeout is requeued up to the cap and then ends infra-abandoned", () => {
  const root = fixture(TIMEOUT, BUSY);
  const r = scoped(root);
  assert.equal(r.status, 76, r.stdout + r.stderr);
  assert.equal(runs(root), 3);
  assert.match(r.stderr, /INFRA-ABANDONED/);
  assert.match(readFileSync(join(root, "tmp/infra-abandoned"), "utf8"), /step=lint/);
  assert.match(readFileSync(join(root, "tmp/gate-failure.scoped.txt"), "utf8"), /kind=infra-abandoned/);
  assert.ok(!existsSync(join(root, "tmp/environment-failure")));
  const log = readFileSync(join(root, "run.ndjson"), "utf8");
  assert.equal(log.split("\n").filter((l) => l.includes('"infra-retry"')).length, 2);
  assert.match(log, /"type":"infra-abandoned"/);
});

test("the retry cap is configurable", () => {
  const root = fixture(TIMEOUT, BUSY);
  assert.equal(scoped(root, { CEZAR_INFRA_RETRIES: "1" }).status, 76);
  assert.equal(runs(root), 2);
});

test("a timeout that clears on a requeue passes", () => {
  const root = fixture(`[ "$(wc -l < "$COUNTER")" -ge 2 ] || { ${TIMEOUT}; }`, BUSY);
  const r = scoped(root, { COUNTER: join(root, "counter") });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(runs(root), 2);
  assert.ok(!existsSync(join(root, "tmp/infra-abandoned")));
});

test("a real test failure is not requeued", () => {
  const root = fixture('echo "not ok 1 - a real failure"; exit 1', BUSY);
  const r = scoped(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(runs(root), 1);
  assert.ok(!existsSync(join(root, "tmp/infra-abandoned")));
});

test("a timeout on an idle machine is not requeued", () => {
  const root = fixture(TIMEOUT, IDLE);
  const r = scoped(root);
  assert.equal(r.status, 75, r.stdout + r.stderr);
  assert.equal(runs(root), 1);
  assert.ok(!existsSync(join(root, "tmp/infra-abandoned")));
});

test("the infra subcommand reads the marker", () => {
  const root = fixture(TIMEOUT, BUSY);
  const env = { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "gate-scratch") };
  const run = () => spawnSync("bash", ["vito/cezar/cezar-gate.sh", "infra"], { cwd: root, encoding: "utf8", env });
  assert.equal(run().status, 1);
  scoped(root);
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /infra-abandoned/);
});

test("afk-ticket routes exhausted requeues to a distinct infra-abandoned end", () => {
  const y = readFileSync("vito/cezar/afk-ticket.yaml", "utf8");
  assert.match(y, /from: scoped\.fail, to: infrascoped/);
  assert.match(y, /from: infrascoped\.pass, to: infraabandoned/);
  assert.match(y, /from: infrascoped\.fail, to: envfail/);
  for (const n of ["wholetree", "covcapture", "covscore"]) assert.match(y, new RegExp(`from: ${n}\\.fail, to: infragate`));
  assert.match(y, /from: infragate\.pass, to: infraabandoned/);
  assert.match(y, /from: infragate\.fail, to: gateenv/);
  assert.match(y, /id: infraabandoned\n.*\n.*type: end\n.*status: failed/);
});
