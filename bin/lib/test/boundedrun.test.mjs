import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readdirSync, readFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { BASH, linkBoringTools } from "./gitleakspin-helpers.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const MODULE = resolve(ROOT, "bin", "lib", "boundedrun.sh");
const WATCHDOG = `( sleep "$tmo" & nap=$!; trap 'kill "$nap" 2>/dev/null; exit 0' TERM; wait "$nap" && kill "$gpid" 2>/dev/null ) >/dev/null 2>&1 &`;

const run = (script) => {
  const dir = mkdtempSync(resolve(tmpdir(), "boundedrun-"));
  const tools = join(dir, "tools");
  mkdirSync(tools, { recursive: true });
  linkBoringTools(tools);
  try {
    const file = join(dir, "probe.sh");
    writeFileSync(file, script);
    return spawnSync(BASH, [file], { cwd: dir, encoding: "utf8", timeout: spawnBackstopMs(), env: { PATH: tools } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
  const t0 = Date.now();
  const r = harness(`bounded_run "$PWD/out" 1 sleep 30\necho "rc=$?"`);
  const wall = Date.now() - t0;
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rc=143/, "a killed child reports its signal exit code");
  assert.ok(wall >= 900, `the watchdog must wait out the timeout (wall ${wall}ms)`);
  assert.ok(wall < 15000, `the hung child must die at the timeout, not run on (wall ${wall}ms)`);
});

test("the bound holds with no timeout(1) on the PATH: the scrubbed tool dir carries none", () => {
  const r = harness(`command -v timeout >/dev/null 2>&1 && echo "timeout-present" || echo "timeout-absent"`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /timeout-absent/);
});

test("#1407 the bounded subshell watchdog exists in exactly one shipped module", () => {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "test" ? [] : walk(full);
      return entry.name.endsWith(".sh") ? [full] : [];
    });
  const hits = walk(resolve(ROOT, "bin"))
    .filter((file) => readFileSync(file, "utf8").includes(WATCHDOG))
    .map((file) => file.slice(ROOT.length + 1))
    .sort();
  assert.deepEqual(hits, ["bin/lib/boundedrun.sh"], "the house watchdog line must live only in boundedrun.sh — a second copy is the duplication this ticket retires");
});
