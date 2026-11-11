import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const TEST_PARALLEL = join(ROOT, "scripts", "test-parallel.mjs");
const DOMAINS = join(ROOT, ".github", "scripts", "domains.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("heartbeatSecs parses SUITE_HEARTBEAT_SECS and falls back to 15", async () => {
  const { heartbeatSecs } = await import("../.github/scripts/suite-heartbeat.mjs");
  assert.equal(heartbeatSecs({}), 15);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "7.5" }), 7.5);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "banana" }), 15);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "0" }), 15);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "-3" }), 15);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "" }), 15);
  assert.equal(heartbeatSecs(undefined), 15);
});

test("startSuiteHeartbeat emits composed lines only for ticks with observed progress", async () => {
  const { startSuiteHeartbeat } = await import("../.github/scripts/suite-heartbeat.mjs");
  const lines = [];
  const hb = startSuiteHeartbeat({
    write: (line) => lines.push(line),
    compose: (elapsed, pending) => `hb ${elapsed}s ${pending}B`,
    intervalSecs: 0.05,
  });
  hb.observe(10);
  await sleep(180);
  assert.ok(lines.length >= 1, `expected at least one heartbeat line, got ${JSON.stringify(lines)}`);
  assert.match(lines[0], /^hb \d+s 10B$/);
  const afterSilence = lines.length;
  hb.observe(5);
  await sleep(180);
  assert.ok(lines.length > afterSilence, "a new observation must produce a new line");
  hb.stop();
  const afterStop = lines.length;
  hb.observe(9);
  await sleep(180);
  assert.equal(lines.length, afterStop, "stop() must end emission");
});

test("startSuiteHeartbeat stays silent when no bytes were observed", async () => {
  const { startSuiteHeartbeat } = await import("../.github/scripts/suite-heartbeat.mjs");
  const lines = [];
  const hb = startSuiteHeartbeat({
    write: (line) => lines.push(line),
    compose: (elapsed, pending) => `hb ${elapsed}s ${pending}B`,
    intervalSecs: 0.05,
  });
  await sleep(250);
  hb.stop();
  assert.deepEqual(lines, [], "ticks without observed progress must not emit");
});

function fixtureTest(dir, name, body) {
  writeFileSync(join(dir, name), `import { test } from "node:test";\ntest(${JSON.stringify(name)}, ${body});\n`);
}

function spawnTestParallel(dir, env) {
  return spawnSync(process.execPath, [TEST_PARALLEL, join(dir, "*.test.mjs")], {
    cwd: dir,
    encoding: "utf8",
    timeout: 30000,
    env: { ...process.env, ...env },
  });
}

test("test-parallel emits heartbeat lines while shards stream and keeps the final TAP on stdout", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hb-stream-"));
  try {
    const stagger = async (name, ms) =>
      writeFileSync(
        join(dir, name),
        `import { test } from "node:test";\ntest("s", async () => { await new Promise((r) => setTimeout(r, ${ms})); });\n`,
      );
    await stagger("a1.test.mjs", 250);
    await stagger("a2.test.mjs", 550);
    await stagger("a3.test.mjs", 850);
    await stagger("a4.test.mjs", 1150);
    const r = spawnTestParallel(dir, { SUITE_HEARTBEAT_SECS: "0.15" });
    assert.equal(r.status, 0, `test-parallel exited ${r.status}: ${r.stderr}`);
    const beats = r.stderr.split("\n").filter((l) => /^test-parallel: \d+s elapsed — shard [AB]:/.test(l));
    assert.ok(beats.length >= 1, `expected heartbeat lines on stderr, got:\n${r.stderr}`);
    assert.match(beats.at(-1), /B captured$/);
    assert.match(r.stdout, /^# tests 2$/m);
    assert.match(r.stdout, /^# pass 2$/m);
    assert.match(r.stdout, /^# fail 0$/m);
    for (const beat of beats) {
      assert.doesNotMatch(beat, /^(# tests|# pass|# fail|ok \d|not ok \d)/, "heartbeat lines must not collide with TAP patterns");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test-parallel still kills a wedged shard at its watchdog bound and fails loudly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hb-hang-"));
  try {
    writeFileSync(
      join(dir, "stuck.test.mjs"),
      `import { test } from "node:test";\ntest("stuck", async () => { await new Promise((r) => setTimeout(r, 60000)); });\n`,
    );
    writeFileSync(join(dir, "fast.test.mjs"), `import { test } from "node:test";\ntest("fast", () => {});\n`);
    const r = spawnTestParallel(dir, { SUITE_WATCHDOG_MS: "700" });
    assert.equal(r.status, 1, `expected the watchdog to fail the run, got status ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /test-parallel: WATCHDOG — 0\.7s elapsed, killing both shards/);
    assert.match(r.stdout, /ok 1 - fast/, "the healthy shard's partial TAP must still be flushed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("domains runCommand streams progress lines and preserves log content and status", async () => {
  const { runCommand } = await import("../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-domains-"));
  const logBase = join(dir, "run");
  const lines = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  process.env.SUITE_HEARTBEAT_SECS = "0.15";
  process.stderr.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    const ok = await runCommand(dir, "streaming", { command: "echo a; sleep 0.35; echo b; sleep 0.35; echo c", tap: false }, 0, logBase);
    assert.equal(ok.status, 0);
    assert.equal(readFileSync(ok.logPath, "utf8"), "a\nb\nc\n");
    assert.match(ok.logPath, /\.streaming-0\.log$/);
    assert.ok(
      lines.some((l) => /^domains: streaming progressing — \d+s elapsed, \d+ B captured since the previous line\n$/.test(l)),
      `expected a progress line, got:\n${lines.join("")}`,
    );
    const bad = await runCommand(dir, "failing", { command: "echo boom >&2; exit 3", tap: false }, 0, logBase);
    assert.equal(bad.status, 3);
    assert.equal(readFileSync(bad.logPath, "utf8"), "boom\n");
    const sig = await runCommand(dir, "signalled", { command: "kill -9 $$", tap: false }, 0, logBase);
    assert.equal(sig.status, 1);
  } finally {
    process.stderr.write = origWrite;
    delete process.env.SUITE_HEARTBEAT_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});
