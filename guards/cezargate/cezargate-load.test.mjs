import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "../cezarenv.mjs";
import { parseRun, table, total } from "../../vito/cezar/steptimes.mjs";

const LIB = join(process.cwd(), "vito/cezar/lib/gate-load.sh");
const GATE = join(process.cwd(), "vito/cezar/cezar-gate.sh");

function sample(extra, body = "load_sample scoped start") {
  const dir = mkdtempSync(join(tmpdir(), "load-"));
  const log = join(dir, "run.ndjson");
  writeFileSync(log, "");
  const loadavg = join(dir, "loadavg");
  writeFileSync(loadavg, "3.00 2.00 1.00 1/100 1\n");
  const env = { ...cleanEnv(), CEZAR_RUN_LOG: log, CEZAR_LOADAVG_FILE: loadavg, CEZAR_SLOT_CPUS_TOTAL: "6", ...extra };
  const r = spawnSync("bash", ["-c", `. "${LIB}"; ${body}`], { encoding: "utf8", env });
  return { r, dir, line: () => JSON.parse(readFileSync(log, "utf8").trim().split("\n").pop()) };
}

function psiFile(dir, avg10) {
  const f = join(dir, "cpu");
  writeFileSync(f, `some avg10=${avg10} avg60=0.00 avg300=0.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`);
  return f;
}

test("a sample writes loadavg and psi to the run log and to the gate output", () => {
  const dir = mkdtempSync(join(tmpdir(), "psi-"));
  const s = sample({ CEZAR_PSI_FILE: psiFile(dir, "4.50") });
  assert.match(s.r.stdout, /load: step=scoped phase=start loadavg=3.00,2.00,1.00 cpus=6 psi_some_avg10=4.50 source=psi contended=false/);
  const e = s.line();
  assert.deepEqual([e.type, e.step, e.phase, e.source, e.contended, e.psiSomeAvg10], ["load-sample", "scoped", "start", "psi", false, 4.5]);
});

test("cpu pressure at the threshold flags the step contended", () => {
  const dir = mkdtempSync(join(tmpdir(), "psi-"));
  assert.equal(sample({ CEZAR_PSI_FILE: psiFile(dir, "20.00") }).line().contended, true);
  assert.equal(sample({ CEZAR_PSI_FILE: psiFile(dir, "19.99") }).line().contended, false);
  assert.equal(sample({ CEZAR_PSI_FILE: psiFile(dir, "30.00"), CEZAR_PSI_CONTENDED: "50" }).line().contended, false);
});

test("without /proc/pressure/cpu the load average per cpu decides", () => {
  const busy = sample({ CEZAR_PSI_FILE: "/nonexistent/cpu", CEZAR_SLOT_CPUS_TOTAL: "3" }).line();
  assert.deepEqual([busy.source, busy.psiSomeAvg10, busy.contended], ["loadavg", null, true]);
  assert.equal(sample({ CEZAR_PSI_FILE: "/nonexistent/cpu" }).line().contended, false);
});

test("a sample without a run log still prints and succeeds", () => {
  const s = sample({ CEZAR_RUN_LOG: "" }, "load_sample scoped end");
  assert.equal(s.r.status, 0, s.r.stderr);
  assert.match(s.r.stdout, /phase=end/);
});

test("the gate load subcommand samples one step phase and rejects a bad call", () => {
  const dir = mkdtempSync(join(tmpdir(), "psi-"));
  const log = join(dir, "run.ndjson");
  writeFileSync(log, "");
  const env = { ...cleanEnv(), CEZAR_RUN_LOG: log, CEZAR_PSI_FILE: psiFile(dir, "1.00") };
  const ok = spawnSync("bash", [GATE, "load", "shape", "end"], { encoding: "utf8", env });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(readFileSync(log, "utf8"), /"step":"shape","phase":"end"/);
  assert.equal(spawnSync("bash", [GATE, "load", "shape"], { encoding: "utf8", env }).status, 2);
});

test("a gate step is bracketed by a start and an end sample, even when it fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "psi-"));
  const log = join(dir, "run.ndjson");
  writeFileSync(log, "");
  const env = { ...cleanEnv(), CEZAR_RUN_LOG: log, CEZAR_PSI_FILE: psiFile(dir, "1.00"), CEZAR_ROOT: dir };
  const r = spawnSync("bash", [GATE, "coverage-score"], { encoding: "utf8", env });
  assert.notEqual(r.status, 0);
  const phases = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((e) => `${e.step}:${e.phase}`);
  assert.deepEqual(phases, ["coverage-score:start", "coverage-score:end"]);
  assert.match(r.stdout, /phase=end/);
});

const CEZARGATE_LOG = [
  { type: "step-start", stepId: "scoped", ts: "2026-01-01T00:00:00.000Z" },
  { type: "load-sample", step: "scoped", phase: "start", contended: true, ts: "2026-01-01T00:00:00.100Z" },
  { type: "step-end", stepId: "scoped", ts: "2026-01-01T00:00:10.000Z" },
  { type: "step-start", stepId: "covcapture", ts: "2026-01-01T00:00:10.000Z" },
  { type: "load-sample", step: "coverage-capture", phase: "start", contended: false, ts: "2026-01-01T00:00:10.100Z" },
  { type: "step-end", stepId: "covcapture", ts: "2026-01-01T00:05:10.000Z" },
  { type: "step-start", stepId: "implement", ts: "2026-01-01T00:05:10.000Z" },
  { type: "step-end", stepId: "implement", ts: "2026-01-01T00:05:20.000Z" },
]
  .map((e) => JSON.stringify(e))
  .join("\n");

test("step wall time comes from the start/end pairs and carries the contended flag", () => {
  const steps = parseRun(CEZARGATE_LOG);
  assert.equal(steps.get("covcapture").seconds, 300);
  assert.equal(total(steps), 320);
  const t = table([{ name: "after", steps }]);
  assert.match(t, /\| scoped \| 10s \(contended\) \|/);
  assert.match(t, /\| covcapture \| 300s \|/);
  assert.match(t, /\| implement \| 10s \(no load sample\) \|/);
  assert.match(t, /\| \*\*total\*\* \| 320s \|/);
});
