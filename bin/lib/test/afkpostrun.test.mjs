import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const MODULE = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afkpostrun.sh");

function makeDir({ midMerge = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "afkpostrun-")));
  const log = join(dir, "afk.log");
  writeFileSync(log, "run output bytes\n");
  writeFileSync(join(dir, "cap"), "captured output\n");
  writeFileSync(join(dir, "calls"), "");
  if (midMerge) {
    execSync("git init -q -b main && git -c user.email=t@t -c user.name=t commit --allow-empty -q -m init && git rev-parse HEAD > \"$(git rev-parse --git-path MERGE_HEAD)\"", { cwd: dir, stdio: "ignore" });
  }
  return { dir, log, cap: join(dir, "cap"), calls: join(dir, "calls") };
}

function run(f, { rc = "0", syncBranch = "" , midMerge = false } = {}) {
  const script = [
    "set -euo pipefail",
    `CALLS=${JSON.stringify(f.calls)}`,
    `LOG=${JSON.stringify(f.log)}`,
    'info() { printf \'info\\t%s\\n\' "$*" >> "$CALLS"; }',
    'warn() { printf \'warn\\t%s\\n\' "$*" >> "$CALLS"; }',
    `afksync_scan() { printf 'scan\\t%s\\n' "$1" >> "$CALLS"; [[ -n "\${SYNC_BRANCH:-}" ]] && { printf '%s\\n' "$SYNC_BRANCH"; return 0; }; return 1; }`,
    'afksync_guide() { printf \'guide\\t%s\\n\' "$*" >> "$CALLS"; }',
    'afkreport_sync_failed() { printf \'syncfailed\\t%s\\n\' "$*" >> "$CALLS"; }',
    'afkreport_emit() { printf \'emit\\t%s\\n\' "$*" >> "$CALLS"; }',
    'afklogrotate_run() { printf \'rotate\\t%s\\n\' "$*" >> "$CALLS"; }',
    'afkrunlog_cleanup() { printf \'cleanup\\n\' >> "$CALLS"; }',
    'afkrunlog_echo_since() { printf \'echo\\t%s\\n\' "$*" >> "$CALLS"; }',
    `source ${JSON.stringify(MODULE)}`,
    'AFKREPORT_BASE="base-sha"',
    'AFKREPORT_HOSTBRANCH="work/host"',
    `SYNC_BRANCH=${JSON.stringify(syncBranch)}`,
    'afk_post_run "$LOG" "$PWD/cap" "$1"',
    'echo "rc=$?"',
  ].join("\n");
  const r = spawnSync("bash", ["-c", script, "bash", rc], {
    cwd: f.dir,
    encoding: "utf8",
    timeout: spawnBackstopMs(),
  });
  assert.equal(r.status, 0, `the phase must run to completion under set -e (rc ${rc}):\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  const calls = readFileSync(f.calls, "utf8").split("\n").filter(Boolean);
  return { calls, stdout: r.stdout };
}

const sizeOf = (f) => String(readFileSync(f.log).length);

test("the interrupted run (130/143) cleans up and nothing else — no scan, no report, no rotate", () => {
  for (const rc of ["130", "143"]) {
    const f = makeDir();
    try {
      const { calls, stdout } = run(f, { rc });
      assert.deepEqual(calls, ["cleanup"], `rc ${rc}: the sequence is cleanup alone — the run died on a signal, nothing post-run ran:\n${calls.join("\n")}`);
      assert.match(stdout, /rc=0/, "the phase hands control back with status 0 — the caller exits with the run's own code");
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test("the sync-failure scan consumes the documented capture and keeps it — guide, no cleanup, no rotate", () => {
  const f = makeDir({ midMerge: true });
  try {
    const { calls } = run(f, { rc: "1", syncBranch: "sandcastle/20261218-000000-abcdef" });
    const size = sizeOf(f);
    assert.deepEqual(calls, [
      `scan\t${f.dir}/cap`,
      `syncfailed\tsandcastle/20261218-000000-abcdef work/host ${f.dir}/afk.log`,
      `echo\t${f.dir}/afk.log ${size}`,
      "guide\tsandcastle/20261218-000000-abcdef 1 " + f.dir + "/afk.log",
      `warn\tcaptured run output kept at ${f.dir}/cap — paste it on the issue if you report the failure.`,
    ], `the failure path runs scan -> sync-failed -> echo-since -> guide -> warn and stops:\n${calls.join("\n")}`);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the clean successful run reports, echoes, rotates and cleans up — and says nothing about an exit code", () => {
  const f = makeDir();
  try {
    const { calls, stdout } = run(f, { rc: "0" });
    const size = sizeOf(f);
    assert.deepEqual(calls, [
      `scan\t${f.dir}/cap`,
      `emit\tbase-sha work/host ${f.dir}/afk.log`,
      `echo\t${f.dir}/afk.log ${size}`,
      `rotate\t${f.dir}/afk.log`,
      "cleanup",
    ], `the success sequence is scan -> emit -> echo-since -> rotate -> cleanup:\n${calls.join("\n")}`);
    assert.doesNotMatch(stdout + calls.join("\n"), /AFK run finished/, "a clean exit prints no exit-code line");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the failed run reports, echoes and cleans up without rotating — and names its exit code", () => {
  const f = makeDir();
  try {
    const { calls, stdout } = run(f, { rc: "7" });
    const size = sizeOf(f);
    assert.deepEqual(calls, [
      `scan\t${f.dir}/cap`,
      `emit\tbase-sha work/host ${f.dir}/afk.log`,
      `echo\t${f.dir}/afk.log ${size}`,
      "cleanup",
      `info\tAFK run finished — exit 7 (details: ${f.dir}/afk.log)`,
    ], `a non-zero run rotates nothing and closes with the exit-code line:\n${calls.join("\n")}`);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("echo-since receives the run log's size at phase entry, not a stale figure", () => {
  const f = makeDir();
  try {
    const { calls } = run(f, { rc: "0" });
    const echo = calls.find((c) => c.startsWith("echo\t"));
    assert.equal(echo, `echo\t${f.dir}/afk.log ${sizeOf(f)}`, "the echo-since argument is the log's current byte size");
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test("the clean tree reports mid=0 to the guide when no merge is in progress", () => {
  const f = makeDir();
  try {
    const { calls } = run(f, { rc: "1", syncBranch: "sandcastle/x" });
    assert.ok(calls.some((c) => c === "guide\tsandcastle/x 0 " + f.dir + "/afk.log"), `a clean tree passes mid=0:\n${calls.join("\n")}`);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});