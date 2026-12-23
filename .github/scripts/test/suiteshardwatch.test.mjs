import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";
import { DEFAULT_PROGRESS_WINDOW_MS, killLine, shardWatchLimits, watchShards } from "../suite-shardwatch.mjs";
import { DEFAULT_TEST_TIMEOUT_MS } from "../suite-guard.mjs";

const TEST_PARALLEL = join(resolve(import.meta.dirname, "..", "..", ".."), "scripts", "test-parallel.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => /^[^Zz]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
const run = (dir, env) =>
  spawnSync(process.execPath, [TEST_PARALLEL, join(dir, "*.test.mjs")], { cwd: dir, encoding: "utf8", timeout: spawnBackstopMs(), env: { ...cleanFixtureEnv(), ...env } });

function fixture(body) {
  const dir = mkdtempSync(join(tmpdir(), "shardwatch-"));
  const pidFile = join(dir, "grandchild.pid");
  writeFileSync(
    join(dir, "fixture.test.mjs"),
    `import { test } from "node:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
test("fixture", async () => {
  const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  writeFileSync(${JSON.stringify(pidFile)}, String(gc.pid));
  ${body}
  gc.kill();
});
`,
  );
  writeFileSync(join(dir, "fast.test.mjs"), `import { test } from "node:test";\ntest("fast", () => {});\n`);
  return { dir, pidFile };
}

async function assertGroupGone(pidFile) {
  const pid = Number(readFileSync(pidFile, "utf8"));
  for (let i = 0; i < 300 && alive(pid); i++) await sleep(10);
  assert.ok(!alive(pid), `grandchild ${pid} survived the kill`);
}

const WATCH_PID = 4242424;

function watchTicks(ticks) {
  const killed = [];
  let poll = 0;
  const watch = watchShards({
    shards: [{ name: "shard A", child: { pid: WATCH_PID, exitCode: null, signalCode: null } }],
    limits: { windowMs: 1000, ceilingMs: 60000 },
    onKill: (rule, line) => killed.push({ rule, line }),
    readTable: () => [{ pid: WATCH_PID, ppid: 1, pgrp: WATCH_PID, ticks: ticks(++poll), cmd: "node --test fixture.test.mjs" }],
  });
  return { killed, stop: watch.stop };
}

async function watchFor(ms, ticks) {
  const watch = watchTicks(ticks);
  await sleep(ms);
  watch.stop();
  return watch.killed;
}

test("a shard whose tree keeps accruing CPU is progress, so the silence rule never fires on it", async () => {
  const killed = await watchFor(2500, (poll) => 100 + poll * 50);
  assert.equal(killed.length, 0, `a shard burning CPU on every poll must not be called silent — the rule is "wrote no TAP and used no CPU", and this one used CPU each time: ${JSON.stringify(killed)}`);
});

test("a shard whose tree stops accruing CPU is called silent, naming the shard, the window and the CPU seen", async () => {
  const killed = await watchFor(2500, (poll) => (poll === 1 ? 100 : 150));
  assert.equal(killed.length, 1, `a shard that stopped accruing CPU past a 1s window must be killed exactly once: ${JSON.stringify(killed)}`);
  assert.equal(killed[0].rule, "silence");
  assert.match(killed[0].line, /silence: shard A wrote no TAP and used no CPU across its process tree for [\d.]+s \(window 1s, SUITE_PROGRESS_WINDOW_MS\)/, `the kill must name the shard, the quiet stretch and the window: ${killed[0].line}`);
  assert.match(killed[0].line, /last test started fixture\.test\.mjs, CPU seen 0\.5s/, `the kill must name the last test the shard started and the CPU it did use: ${killed[0].line}`);
});

test("a shard that blocks silently is killed at the window, naming the silence rule, the last test and the CPU seen", async () => {
  const { dir, pidFile } = fixture(`await new Promise((r) => setTimeout(r, 60000));`);
  try {
    const r = run(dir, { SUITE_PROGRESS_WINDOW_MS: "15000" });
    const reaped = r.stderr.includes("suite-supervisor: exit 8");
    assert.ok([1, 8].includes(r.status) && reaped === (r.status === 8), `a watchdog kill fails the run — 1, or 8 with the supervisor's reaped descendant, and the code never contradicts the naming line — never a pass or a skip: ${r.stderr}`);
    assert.match(r.stderr, /WATCHDOG — [\d.]+s elapsed, killing both shards \(silence: shard [AB] wrote no TAP and used no CPU/);
    assert.match(r.stderr, /last test started [^;]*fixture\.test\.mjs, CPU seen \d+\.\ds/);
    await assertGroupGone(pidFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a shard that burns CPU forever is killed by the ceiling, naming the ceiling rule and taking the group", async () => {
  const { dir, pidFile } = fixture(`for (;;) {}`);
  try {
    const r = run(dir, { SUITE_PROGRESS_WINDOW_MS: "3000", SUITE_WATCHDOG_MS: "9000" });
    const reaped = r.stderr.includes("suite-supervisor: exit 8");
    assert.ok([1, 8].includes(r.status) && reaped === (r.status === 8), `a watchdog kill fails the run — 1, or 8 with the supervisor's reaped descendant, and the code never contradicts the naming line — never a pass or a skip: ${r.stderr}`);
    assert.match(r.stderr, /WATCHDOG — [\d.]+s elapsed, killing both shards \(ceiling: the 9s wall-clock ceiling/);
    await assertGroupGone(pidFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the limits default to a window past the per-test deadline and a 3600s ceiling, and bad values fall back", () => {
  assert.ok(DEFAULT_PROGRESS_WINDOW_MS > DEFAULT_TEST_TIMEOUT_MS, `the silence window (${DEFAULT_PROGRESS_WINDOW_MS}ms) must outlast the per-test deadline (${DEFAULT_TEST_TIMEOUT_MS}ms): at equal values the watchdog kills the shard in the same instant node would report testTimeoutFailure, so a hung test arrives as an opaque kill instead of a named failure`);
  assert.deepEqual(shardWatchLimits({}), { windowMs: DEFAULT_PROGRESS_WINDOW_MS, ceilingMs: 3600000 });
  assert.deepEqual(shardWatchLimits({ SUITE_PROGRESS_WINDOW_MS: "x", SUITE_WATCHDOG_MS: "-1" }), { windowMs: DEFAULT_PROGRESS_WINDOW_MS, ceilingMs: 3600000 });
  assert.deepEqual(shardWatchLimits({ SUITE_PROGRESS_WINDOW_MS: "2000", SUITE_WATCHDOG_MS: "9000" }), { windowMs: 2000, ceilingMs: 9000 });
  assert.ok(shardWatchLimits({}).ceilingMs > 150000);
});

test("the kill line names the rule", () => {
  const shards = [{ name: "shard A", lastFile: null, cpuTicks: 250 }];
  const base = { elapsedMs: 5000, windowMs: 3000, ceilingMs: 9000, shards };
  assert.match(killLine("silence", { ...base, quiet: { name: "shard A", quietMs: 3100 } }), /silence: shard A .* last test started none seen, CPU seen 2\.5s/);
  assert.match(killLine("ceiling", base), /ceiling: the 9s wall-clock ceiling/);
});
