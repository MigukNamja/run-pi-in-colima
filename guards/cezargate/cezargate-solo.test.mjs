import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { cpTree } from "../../harness/lib/cptree.mjs";

const OK = "ok 1 - x\\n1..1\\n# tests 1\\n# pass 1\\n# fail 0\\n# cancelled 0\\n";
const GUARD = `import { appendFileSync } from "node:fs";
const f = process.argv.slice(2).pop();
appendFileSync(process.env.SOLO_LOG ?? "/dev/null", f + " tmp=" + process.env.TMPDIR + " conc=" + process.env.SUITE_TEST_CONCURRENCY + "\\n");
if (f.includes("fails")) { process.stdout.write("not ok 1 - x\\n1..1\\n# tests 1\\n# pass 0\\n# fail 1\\n# cancelled 0\\n"); process.exit(1); }
process.stdout.write("${OK}");
`;
const TAP = [
  "# Subtest: ./slow.test.mjs",
  "    not ok 1 - inner timed out",
  "not ok 1 - ./slow.test.mjs",
  "# Subtest: ./fails.test.mjs",
  "    not ok 1 - inner broke",
  "not ok 2 - ./fails.test.mjs",
];
const VERIFY = (tapLines) => `if [ "$1" = --list ]; then printf '%s\\n' suite health; exit 0; fi
printf '%s\\n' ${tapLines.map((l) => `'${l}'`).join(" ")} > "$VERIFY_LOG.host-0.log"
echo '11 domain suites passed, 0 failed, 0 could not run'
echo '   failed: health'
exit 1
`;

function fixture(tap) {
  const root = mkdtempSync(join(tmpdir(), "cezargate-solo-"));
  for (const d of ["vito/cezar/lib", ".github/scripts", "tmp"]) mkdirSync(join(root, d), { recursive: true });
  cpTree("vito/cezar/cezar-gate.sh", join(root, "vito/cezar/cezar-gate.sh"));
  for (const l of ["gate-common.sh", "gate-preflight.sh", "gate-env.sh", "gate-slots.sh", "gate-lazybase.sh", "gate-load.sh"]) cpTree(`vito/cezar/lib/${l}`, join(root, "vito/cezar/lib", l));
  writeFileSync(join(root, ".github/scripts/suite-guard.mjs"), GUARD);
  writeFileSync(join(root, ".github/scripts/verify-local.sh"), VERIFY(tap));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { gate: "x", verify: "bash .github/scripts/verify-local.sh" } }));
  writeFileSync(join(root, "tmp/step-baseline.txt"), "");
  for (const f of ["slow", "fails"]) writeFileSync(join(root, `${f}.test.mjs`), "");
  return root;
}

function gate(root, cmd) {
  const env = { ...cleanEnv(), CEZAR_GATE_TMP: join(root, "scratch"), CEZAR_GATE_TMP_RESOLVED: "", CEZAR_SLOT_DIR: join(root, "slots"), CEZAR_SLOTS: "1", SOLO_LOG: join(root, "solo.log"), CEZAR_FLAKY_LEDGER: join(root, "ledger.ndjson"), CEZ_RUN_ID: "run42" };
  return spawnSync("bash", ["vito/cezar/cezar-gate.sh", cmd], { cwd: root, encoding: "utf8", env });
}

const lines = (p) => readFileSync(p, "utf8").trim().split("\n");

test("a baseline file that fails in the suite but passes alone is flaky with a ledger line, not a baseline failure", () => {
  const root = fixture(TAP.slice(0, 3));
  const r = gate(root, "suite-baseline");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), "");
  const e = JSON.parse(lines(join(root, "ledger.ndjson"))[0]);
  assert.deepEqual([e.type, e.test, e.step, e.runId], ["flaky-test", "./slow.test.mjs", "baseline", "run42"]);
  assert.ok(Array.isArray(e.loadavg));
  assert.match(r.stdout, /flaky: .\/slow.test.mjs/);
});

test("a baseline file that also fails alone stays a baseline failure, the re-run alone, in its own tmp dir, under a slot", () => {
  const root = fixture(TAP);
  const r = gate(root, "suite-baseline");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const base = readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8");
  assert.match(base, /inner broke/);
  assert.match(base, /not ok 2 - .\/fails.test.mjs/);
  assert.doesNotMatch(base, /slow/);
  const solo = lines(join(root, "solo.log"));
  assert.equal(solo.length, 2);
  assert.match(solo[0], /^\.\/slow\.test\.mjs tmp=.*\/solo\.\w+ conc=\d+$/);
  assert.match(r.stdout, /slot: acquired slot 0 of 1/);
});

test("a failure with no file to re-run is kept, never excused", () => {
  const root = fixture(["not ok 1 - old breaks"]);
  gate(root, "suite-baseline");
  assert.match(readFileSync(join(root, "tmp/suite-baseline.txt"), "utf8"), /old breaks/);
  assert.ok(!existsSync(join(root, "solo.log")));
});

test("wholetree: a step whose only failing file passes alone is flaky and does not fail the gate", () => {
  const root = fixture(TAP.slice(0, 3));
  const r = gate(root, "wholetree");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, "ledger.ndjson"), "utf8"), /"step":"wholetree"/);
});

test("wholetree: a file that fails alone still fails the step", () => {
  const root = fixture(TAP);
  const r = gate(root, "wholetree");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /steps failed: health/);
});

test("wholetree: a step failure with no test file behind it is never excused", () => {
  const root = fixture(["no tap here"]);
  const r = gate(root, "wholetree");
  assert.equal(r.status, 1, r.stdout + r.stderr);
});
