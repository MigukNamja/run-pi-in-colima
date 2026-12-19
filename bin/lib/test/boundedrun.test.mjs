import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readdirSync, readFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { BASH, linkBoringTools, logAll, sleepSpy } from "./gitleakspin-helpers.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const MODULE = resolve(ROOT, "bin", "lib", "boundedrun.sh");
const WATCHDOG_SHAPE = /\(\s*sleep\s+[^&]*&\s*\w+=\$!;.*?\btrap\b.*?\bwait\b.*?\bkill\b[^)]*\)\s*(?:<\/dev\/null\s*)?>\/dev\/null\s+2>&1\s*&/s;
const PROBE = resolve(ROOT, "bin", "lib", "afkdoctorlib", "probe.sh");

const run = (script) => {
  const dir = mkdtempSync(resolve(tmpdir(), "boundedrun-"));
  const tools = join(dir, "tools");
  const sleepLog = join(dir, "sleep.log");
  mkdirSync(tools, { recursive: true });
  linkBoringTools(tools);
  sleepSpy(tools, sleepLog);
  try {
    const file = join(dir, "probe.sh");
    writeFileSync(file, script);
    const r = spawnSync(BASH, [file], { cwd: dir, encoding: "utf8", timeout: spawnBackstopMs(), env: { PATH: tools } });
    r.naps = logAll(sleepLog);
    return r;
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
};

const harness = (body) => run(`set -u\nsource "${MODULE}"\n${body}\n`);

test("bounded_run sources clean, returns the child's exit code, and captures its stdout to the outfile", () => {
  const r = harness(`bounded_run "$PWD/out" 5 printf 'hello'\necho "rc=$?"\ncat out`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rc=0/);
  assert.match(r.stdout, /hello/);
});

test("bounded_run discards the child's stderr and passes a failing exit code through", () => {
  const r = harness(`bounded_run "$PWD/out" 5 bash -c 'echo out; echo err >&2; exit 3'\necho "rc=$?"\ncat out`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rc=3/);
  assert.match(r.stdout, /^out$/m);
  assert.ok(!r.stdout.includes("err"), "the child's stderr must never reach the caller's stdout");
});

test("bounded_run kills a hung child at the timeout instead of waiting it out", () => {
  const r = harness(`bounded_run "$PWD/out" 1 sleep 30\necho "rc=$?"`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rc=143/, "a killed child reports its signal exit code");
  assert.ok(r.naps.includes("1"), "the watchdog naps the configured 1s bound before the kill — a missing or zero window would kill the child before its bound");
});

test("the bound holds with no timeout(1) on the PATH: the scrubbed tool dir carries none", () => {
  const r = harness(`command -v timeout >/dev/null 2>&1 && echo "timeout-present" || echo "timeout-absent"`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /timeout-absent/);
});

const shellFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : shellFiles(full);
    return entry.name.endsWith(".sh") ? [full] : [];
  });

test("#1407 the bounded subshell watchdog exists in exactly one shipped module", () => {
  const hits = shellFiles(resolve(ROOT, "bin"))
    .filter((file) => WATCHDOG_SHAPE.test(readFileSync(file, "utf8")))
    .map((file) => file.slice(ROOT.length + 1))
    .sort();
  assert.deepEqual(hits, ["bin/lib/boundedrun.sh"], "the house watchdog shape must live only in boundedrun.sh — a second copy is the duplication this ticket retires");
});

test("#1989 the doctor's probe takes its watchdog from the shared module", () => {
  const src = readFileSync(PROBE, "utf8");
  assert.match(src, /^source [^\n]*boundedrun\.sh[^\n]*$/m, "the probe must source the shared bounded-run module");
  assert.ok(!WATCHDOG_SHAPE.test(src), "the probe must define no watchdog of its own");
});

test("bounded_watchdog kills the child at the timeout and writes the marker when it fires", () => {
  const r = harness(`sleep 30 & pid=$!
bounded_watchdog "$pid" 1 "$PWD/flag"
kpid=$!
wait "$pid"
echo "rc=$?"
[[ -f flag ]] && echo marker
kill "$kpid" 2>/dev/null || true
wait "$kpid" 2>/dev/null || true`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rc=143/, "a killed child reports its signal exit code");
  assert.match(r.stdout, /marker/, "a fired watchdog leaves its timeout marker behind");
});

test("bounded_watchdog leaves no marker when the child returns before the timeout", () => {
  const r = harness(`printf hi & pid=$!
bounded_watchdog "$pid" 5 "$PWD/flag"
kpid=$!
wait "$pid"
echo "rc=$?"
if [[ -f flag ]]; then echo marker; else echo nomarker; fi
kill "$kpid" 2>/dev/null || true
wait "$kpid" 2>/dev/null || true`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rc=0/);
  assert.match(r.stdout, /nomarker/, "an unfinished timeout writes no marker");
});
