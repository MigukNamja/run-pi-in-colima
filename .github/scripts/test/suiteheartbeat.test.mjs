import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cleanFixtureEnv } from "../suiteclone.mjs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const TEST_PARALLEL = join(ROOT, "scripts", "test-parallel.mjs");
const DOMAINS = join(ROOT, ".github", "scripts", "domains.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, limitMs = 10000) {
  const end = Date.now() + limitMs;
  while (!cond() && Date.now() < end) await sleep(10);
  return cond();
}

test("heartbeatSecs parses SUITE_HEARTBEAT_SECS and falls back to 15", async () => {
  const { heartbeatSecs } = await import("../../../.github/scripts/suite-heartbeat.mjs");
  assert.equal(heartbeatSecs({}), 15);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "7.5" }), 7.5);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "banana" }), 15);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "0" }), 15);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "-3" }), 15);
  assert.equal(heartbeatSecs({ SUITE_HEARTBEAT_SECS: "" }), 15);
  assert.equal(heartbeatSecs(undefined), 15);
});

test("startSuiteHeartbeat emits composed lines only for ticks with observed progress", async () => {
  const { startSuiteHeartbeat } = await import("../../../.github/scripts/suite-heartbeat.mjs");
  const lines = [];
  const hb = startSuiteHeartbeat({
    write: (line) => lines.push(line),
    compose: (elapsed, pending) => `hb ${elapsed}s ${pending}B`,
    intervalSecs: 0.05,
  });
  hb.observe(10);
  await waitFor(() => lines.length >= 1);
  assert.ok(lines.length >= 1, `expected at least one heartbeat line, got ${JSON.stringify(lines)}`);
  assert.match(lines[0], /^hb \d+s 10B$/);
  const afterSilence = lines.length;
  hb.observe(5);
  await waitFor(() => lines.length > afterSilence);
  assert.ok(lines.length > afterSilence, "a new observation must produce a new line");
  hb.stop();
  const afterStop = lines.length;
  hb.observe(9);
  await sleep(300);
  assert.equal(lines.length, afterStop, "stop() must end emission");
});

test("startSuiteHeartbeat stays silent when no bytes were observed", async () => {
  const { startSuiteHeartbeat } = await import("../../../.github/scripts/suite-heartbeat.mjs");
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
    timeout: spawnBackstopMs(),
    env: { ...cleanFixtureEnv(), ...env },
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
    await stagger("a4.test.mjs", 2500);
    const r = spawnTestParallel(dir, { SUITE_HEARTBEAT_SECS: "0.1" });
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
    const r = spawnTestParallel(dir, { SUITE_WATCHDOG_MS: "8000" });
    assert.equal(r.status, 1, `expected the watchdog to fail the run, got status ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /test-parallel: WATCHDOG — \d+(\.\d+)?s elapsed, killing both shards/);
    assert.match(r.stdout, /ok 1 - fast/, "the healthy shard's partial TAP must still be flushed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test-parallel kills the run at the disk cap when suite tmp overflows its ceiling and says why", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hb-diskcap-"));
  try {
    writeFileSync(
      join(dir, "flood.test.mjs"),
      `import { test } from "node:test";\nimport { writeFileSync } from "node:fs";\nimport { join } from "node:path";\ntest("flood", async () => { writeFileSync(join(process.env.TMPDIR, "flood.bin"), Buffer.alloc(2 * 1024 * 1024)); await new Promise((r) => setTimeout(r, 60000)); });\n`,
    );
    const r = spawnTestParallel(dir, { SUITE_TMP_CEILING_MB: "1", SUITE_PROGRESS_WINDOW_MS: "120000", SUITE_WATCHDOG_MS: "120000" });
    assert.equal(r.status, 1, `expected the disk cap to fail the run, got status ${r.status}: ${r.stderr}`);
    assert.match(r.stderr, /test-parallel: DISK CAP — suite tmp grew to \d+ MB, over SUITE_TMP_CEILING_MB=1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("domains runCommand streams progress lines and preserves log content and status", async () => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-domains-"));
  const logBase = join(dir, "run");
  const lines = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  process.env.SUITE_HEARTBEAT_SECS = "0.1";
  process.stderr.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    const ok = await runCommand(dir, { name: "streaming", entry: { command: "echo a; sleep 1; echo b; sleep 1; echo c", tap: false }, index: 0 }, logBase);
    assert.equal(ok.status, 0);
    const okLog = readFileSync(ok.logPath, "utf8");
    assert.match(okLog, /^# domain: streaming \(entry 0\)$/m);
    assert.match(okLog, /^# command: echo a; sleep 1; echo b; sleep 1; echo c$/m);
    assert.match(okLog, /^# deadline: \d+s \(VERIFY_DOMAIN_TIMEOUT_SECS\), drain: \d+s \(VERIFY_DOMAIN_DRAIN_SECS\)$/m);
    assert.match(okLog, /a\nb\nc\n/);
    assert.match(okLog, /^# signal exit: code 0 at \d+\.\d+s$/m);
    assert.match(okLog, /^# signal stdout end at \d+\.\d+s$/m);
    assert.match(okLog, /^# signal stderr end at \d+\.\d+s$/m);
    assert.match(okLog, /^# signal close at \d+\.\d+s$/m);
    assert.match(ok.logPath, /\.streaming-0\.log$/);
    assert.ok(
      lines.some((l) => /^domains: streaming progressing — \d+s elapsed, \d+ B captured since the previous line\n$/.test(l)),
      `expected a progress line, got:\n${lines.join("")}`,
    );
    const bad = await runCommand(dir, { name: "failing", entry: { command: "echo boom >&2; exit 3", tap: false }, index: 0 }, logBase);
    assert.equal(bad.status, 3);
    assert.equal([...readFileSync(bad.logPath, "utf8").matchAll(/^boom$/gm)].length, 1);
    const sig = await runCommand(dir, { name: "signalled", entry: { command: "kill -9 $$", tap: false }, index: 0 }, logBase);
    assert.equal(sig.status, 1);
    assert.match(readFileSync(sig.logPath, "utf8"), /^# signal exit: signal SIGKILL at \d+\.\d+s$/m);
  } finally {
    process.stderr.write = origWrite;
    delete process.env.SUITE_HEARTBEAT_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a domain whose interval passes with zero bytes prints the still-running quiet line", async () => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-quiet-"));
  const lines = [];
  const origWrite = process.stderr.write.bind(process.stderr);
  process.env.SUITE_HEARTBEAT_SECS = "0.1";
  process.stderr.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    const ran = await runCommand(dir, { name: "silent", entry: { command: "sleep 1.5", tap: false }, index: 0 }, join(dir, "run"));
    assert.equal(ran.status, 0);
    assert.ok(
      lines.some((l) => /^domains: silent still running — \d+s elapsed, no output for \d+s\n$/.test(l)),
      `expected a still-running line, got:\n${lines.join("")}`,
    );
  } finally {
    process.stderr.write = origWrite;
    delete process.env.SUITE_HEARTBEAT_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a domain that stops producing output and CPU is killed as hung with its process group", async () => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-deadline-"));
  process.env.VERIFY_DOMAIN_TIMEOUT_SECS = "30";
  process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS = "1";
  try {
    const ran = await runCommand(dir, { name: "wedged", entry: { command: "printf '# tests 1\\n# pass 1\\n'; sleep 120", tap: false }, index: 0 }, join(dir, "run"));
    assert.ok(ran.exceeded, "the run must be reported as exceeded");
    const log = readFileSync(ran.logPath, "utf8");
    assert.match(log, /^# deadline: hung — no output and no CPU time for \d+s at \d+\.\d+s — killing the domain's process group \(SIGTERM\); the TAP above is partial$/m);
    assert.match(log, /# tests 1/);
    assert.match(log, /# pass 1/);
    assert.match(log, /^# signal close at \d+\.\d+s$/m, "the group kill must let close fire");
  } finally {
    delete process.env.VERIFY_DOMAIN_TIMEOUT_SECS;
    delete process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an exit whose close never arrives drains within VERIFY_DOMAIN_DRAIN_SECS and proceeds", async () => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-drain-"));
  process.env.VERIFY_DOMAIN_DRAIN_SECS = "1";
  try {
    const ran = await runCommand(dir, { name: "holder", entry: { command: "echo held; (sleep 120 &); exit 0", tap: false }, index: 0 }, join(dir, "run"));
    assert.equal(ran.status, 0);
    assert.ok(!ran.exceeded);
    const log = readFileSync(ran.logPath, "utf8");
    assert.match(log, /^# signal exit: code 0 at \d+\.\d+s$/m);
    assert.doesNotMatch(log, /^# signal close at /m);
    assert.doesNotMatch(log, /^# signal stdout end at /m, "the pipe holder keeps stdout from ending");
    assert.match(log, /^# exit without close within 1s — a descendant still holds the domain's stdio; proceeding, the verdict derives from the TAP above$/m);
    assert.match(log, /^held$/m);
  } finally {
    delete process.env.VERIFY_DOMAIN_DRAIN_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run mode kills a wedged domain, reports FAIL exceeded, and still runs the contract group", () => {
  const dir = mkdtempSync(join(tmpdir(), "hb-runner-"));
  try {
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "pin.test.mjs"), `import { test } from "node:test";\ntest("pin", () => {});\n`);
    writeFileSync(
      join(dir, "domains.json"),
      JSON.stringify(
        {
          version: 1,
          exempt: [],
          globalTriggers: [".github"],
          contractSuites: [{ path: "test/pin.test.mjs", because: "the fixture's always-run cross-domain pin" }],
          domains: [
            {
              name: "wedged",
              purpose: "fixture domain whose suite prints a TAP summary and then sleeps past any bound",
              paths: ["app.mjs"],
              suite: [{ command: "printf '# tests 2\\n# pass 2\\n'; sleep 120", tap: false, bite: false, rootGlobs: [] }],
              requires: [],
              contracts: [],
              contractlessBecause: "the fixture publishes no contract",
            },
          ],
        },
        null,
        2,
      ),
    );
    const r = spawnSync(
      process.execPath,
      [DOMAINS, "run", "--root", dir, "--all", "--log", join(dir, "run.log")],
      {
        encoding: "utf8",
        timeout: spawnBackstopMs(),
        env: { ...process.env, VERIFY_DOMAIN_TIMEOUT_SECS: "30", CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "1", SUITE_HEARTBEAT_SECS: "0.2" },
      },
    );
    assert.equal(r.status, 1, `the exceeded domain must fail the run (exit ${r.status}):\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /FAIL wedged — exceeded \d+s — printf '# tests 2\\n# pass 2\\n'; sleep 120/);
    assert.match(r.stderr, /domains: wedged still running — \d+s elapsed, no output for \d+s/);
    assert.match(r.stdout, /contract group: PASS/, "the run must move on to the contract group after the kill");
    const shown = r.stdout.match(/^ {3}log  (\S+)$/m)?.[1];
    assert.ok(shown, `the exceeded domain's log must be published:\n${r.stdout}`);
    const log = readFileSync(shown, "utf8");
    assert.match(log, /^# deadline: hung — no output and no CPU time for \d+s at /m);
    assert.match(log, /# pass 2/, "the TAP the domain produced before wedging must survive in the partial log");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
