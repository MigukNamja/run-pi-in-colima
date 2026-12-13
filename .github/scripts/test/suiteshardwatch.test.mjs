import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";
import { killLine, shardWatchLimits } from "../suite-shardwatch.mjs";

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

test("a shard that loops on CPU and prints nothing survives past the progress window", () => {
  const { dir } = fixture(`const end = Date.now() + 8000; while (Date.now() < end) {}`);
  try {
    const r = run(dir, { SUITE_PROGRESS_WINDOW_MS: "3000" });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /WATCHDOG/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a shard that blocks silently is killed at the window, naming the silence rule, the last test and the CPU seen", async () => {
  const { dir, pidFile } = fixture(`await new Promise((r) => setTimeout(r, 60000));`);
  try {
    const r = run(dir, { SUITE_PROGRESS_WINDOW_MS: "3000" });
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

test("the limits default to a 300s window and a 3600s ceiling, and bad values fall back", () => {
  assert.deepEqual(shardWatchLimits({}), { windowMs: 300000, ceilingMs: 3600000 });
  assert.deepEqual(shardWatchLimits({ SUITE_PROGRESS_WINDOW_MS: "x", SUITE_WATCHDOG_MS: "-1" }), { windowMs: 300000, ceilingMs: 3600000 });
  assert.deepEqual(shardWatchLimits({ SUITE_PROGRESS_WINDOW_MS: "2000", SUITE_WATCHDOG_MS: "9000" }), { windowMs: 2000, ceilingMs: 9000 });
  assert.ok(shardWatchLimits({}).ceilingMs > 150000);
});

test("the kill line names the rule", () => {
  const shards = [{ name: "shard A", lastFile: null, cpuTicks: 250 }];
  const base = { elapsedMs: 5000, windowMs: 3000, ceilingMs: 9000, shards };
  assert.match(killLine("silence", { ...base, quiet: { name: "shard A", quietMs: 3100 } }), /silence: shard A .* last test started none seen, CPU seen 2\.5s/);
  assert.match(killLine("ceiling", base), /ceiling: the 9s wall-clock ceiling/);
});
