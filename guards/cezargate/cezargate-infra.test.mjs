import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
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

const PINNED = {
  CEZAR_LOADAVG_FILE: "",
  CEZAR_PSI_FILE: "/nonexistent",
  CEZAR_SLOT_CPUS_TOTAL: "2",
  CEZAR_INFRA_BACKOFF_SECS: "0",
  CEZAR_INFRA_WAIT_CEILING_SECS: "2",
  CEZAR_GATE_ADMISSION_WAIT_SECS: "0",
};

function scoped(root, env = {}) {
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", "scoped"], { cwd: root, encoding: "utf8", env: { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "gate-scratch"), CEZAR_GATE_TMP_RESOLVED: "", ...PINNED, CEZAR_LOADAVG_FILE: join(root, "loadavg"), CEZAR_RUN_LOG: join(root, "run.ndjson"), ...env } });
}

const runs = (root) => readFileSync(join(root, "counter"), "utf8").trim().split("\n").filter(Boolean).length;
const events = (root, type) => readFileSync(join(root, "run.ndjson"), "utf8").split("\n").filter((l) => l.includes(`"${type}"`)).length;
const TIMEOUT = 'echo "   FAIL host — exceeded 180s — node --test"; exit 1';
const BUSY = "8.00 8.00 8.00 1/100 1\n";
const IDLE = "0.10 0.10 0.10 1/100 1\n";

test("a contended timeout waits out the ceiling and then ends infra-abandoned", () => {
  const root = fixture(TIMEOUT, BUSY);
  const r = scoped(root);
  assert.equal(r.status, 76, r.stdout + r.stderr);
  assert.equal(runs(root), 1);
  assert.match(r.stderr, /INFRA-ABANDONED/);
  assert.match(r.stderr, /is contended; waiting/);
  assert.match(readFileSync(join(root, "tmp/infra-abandoned"), "utf8"), /step=lint/);
  assert.match(readFileSync(join(root, "tmp/infra-abandoned"), "utf8"), /why=waited past its 2s ceiling/);
  assert.match(readFileSync(join(root, "tmp/infra-abandoned"), "utf8"), /waited=2/, "the marker reports the seconds actually waited, once");
  assert.match(readFileSync(join(root, "tmp/gate-failure.scoped.txt"), "utf8"), /kind=infra-abandoned/);
  assert.ok(!existsSync(join(root, "tmp/environment-failure")));
  assert.ok(events(root, "load-sample") >= 3, "every poll logs a load-sample event");
  assert.ok(events(root, "infra-abandoned") === 1);
});

test("a contended PSI fixture drives the same path through the pressure branch", () => {
  const root = fixture(TIMEOUT, BUSY);
  const psi = join(root, "psi");
  writeFileSync(psi, "some avg10=95.00 avg60=0.00 avg300=0.00 total=1\n");
  const r = scoped(root, { CEZAR_PSI_FILE: psi });
  assert.equal(r.status, 76, r.stdout + r.stderr);
  assert.equal(runs(root), 1);
  assert.match(readFileSync(join(root, "tmp/infra-abandoned"), "utf8"), /why=waited past its 2s ceiling/);
});

test("the wait ceiling and the requeue cap are configurable", () => {
  const root = fixture(TIMEOUT, BUSY);
  assert.equal(scoped(root, { CEZAR_INFRA_WAIT_CEILING_SECS: "0" }).status, 76);
  assert.equal(runs(root), 1);
});

test("a timeout whose contention clears is waited out and then requeued", () => {
  const root = fixture(`[ "$(wc -l < "$COUNTER")" -ge 2 ] || { ${TIMEOUT}; }`, BUSY);
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "sleep"), `#!/bin/bash\nprintf '%s\\n' "0.00 0.00 0.00 1/1 1" > "$CEZAR_LOADAVG_FILE"\n`);
  chmodSync(join(root, "bin", "sleep"), 0o755);
  const r = scoped(root, { COUNTER: join(root, "counter"), PATH: `${join(root, "bin")}:${process.env.PATH}` });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(runs(root), 2);
  assert.match(r.stderr, /requeue 1 of 2/);
  assert.equal(events(root, "infra-retry"), 1);
  assert.ok(!existsSync(join(root, "tmp/infra-abandoned")));
});

test("the wait ceiling is a hard bound the backoff cannot overshoot", () => {
  const root = fixture(TIMEOUT, BUSY);
  const r = scoped(root, { CEZAR_INFRA_BACKOFF_SECS: "2", CEZAR_INFRA_WAIT_CEILING_SECS: "3" });
  assert.equal(r.status, 76, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "tmp/infra-abandoned"), "utf8"), /waited=3$/m);
});

test("a deferral that clears is reported and the step proceeds", () => {
  const root = fixture("exit 0", BUSY);
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "sleep"), `#!/bin/bash\nprintf '%s\\n' "0.00 0.00 0.00 1/1 1" > "$CEZAR_LOADAVG_FILE"\n`);
  chmodSync(join(root, "bin", "sleep"), 0o755);
  const r = scoped(root, { CEZAR_GATE_ADMISSION_WAIT_SECS: "10", CEZAR_GATE_ADMISSION_BACKOFF_SECS: "0", PATH: `${join(root, "bin")}:${process.env.PATH}` });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(runs(root), 1);
  assert.match(r.stderr, /admission: step lint started after 1s of deferral/);
});

test("a zero requeue cap abandons before the first wait", () => {
  const root = fixture(TIMEOUT, BUSY);
  const r = scoped(root, { CEZAR_INFRA_RETRIES: "0" });
  assert.equal(r.status, 76, r.stdout + r.stderr);
  assert.equal(runs(root), 1);
  assert.match(readFileSync(join(root, "tmp/infra-abandoned"), "utf8"), /why=spent its 0 requeues/);
  assert.equal(events(root, "infra-abandoned"), 1);
});

test("admission defers a contended start and proceeds anyway at the ceiling", () => {
  const root = fixture("exit 0", BUSY);
  const r = scoped(root, { CEZAR_GATE_ADMISSION_WAIT_SECS: "2", CEZAR_GATE_ADMISSION_BACKOFF_SECS: "0" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(runs(root), 1);
  assert.match(r.stderr, /admission: step lint is contended; waiting \d+s/);
  assert.match(r.stderr, /admission: step lint is still contended after 2s of deferral; starting anyway/);
  assert.ok(!existsSync(join(root, "tmp/infra-abandoned")));
});

test("an uncontended start is not deferred", () => {
  const root = fixture("exit 0", IDLE);
  const r = scoped(root, { CEZAR_GATE_ADMISSION_WAIT_SECS: "30" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!/admission/.test(r.stderr), r.stderr);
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
