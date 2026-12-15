import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { domainProgressWindowSecs, DEFAULT_PROGRESS_WINDOW_SECS, domainHardCeilingSecs } from "../domainslib/runone.mjs";
import { DEFAULT_TEST_TIMEOUT_MS } from "../suite-guard.mjs";

const TICK_SECS = 0.3;
const ticking = (secs) => `end=$((SECONDS + ${secs})); while [ "$SECONDS" -lt "$end" ]; do printf 'tick\\n'; sleep ${TICK_SECS}; done`;
const BURNING = "node -e 'const e = Date.now() + 8000; while (Date.now() < e) {}'";

test("a busy host's ceiling and window bounds are configurable and fall back to the defaults", () => {
  assert.ok(
    DEFAULT_PROGRESS_WINDOW_SECS * 1000 > DEFAULT_TEST_TIMEOUT_MS,
    `the domain runner's progress window (${DEFAULT_PROGRESS_WINDOW_SECS}s) must outlast the per-test deadline (${DEFAULT_TEST_TIMEOUT_MS}ms): at equal values the runner kills the domain in the same instant node would report testTimeoutFailure, and the hung check polls every 5s, so a hung test arrives as an opaque domain kill instead of a named failure. The shard killer's window in .github/scripts/suite-shardwatch.mjs carries the same relationship and the same pin`,
  );
  assert.equal(domainProgressWindowSecs({}), DEFAULT_PROGRESS_WINDOW_SECS);
  assert.equal(domainProgressWindowSecs({ CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "7" }), 7);
  assert.equal(domainProgressWindowSecs({ CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "0" }), DEFAULT_PROGRESS_WINDOW_SECS);
  assert.equal(domainHardCeilingSecs({}), 3600);
  assert.equal(domainHardCeilingSecs({ CEZAR_DOMAIN_HARD_CEILING_SECS: "9" }), 9);
  assert.equal(domainHardCeilingSecs({ CEZAR_DOMAIN_HARD_CEILING_SECS: "many" }), 3600);
});

test("a domain that keeps producing output is not killed at VERIFY_DOMAIN_TIMEOUT_SECS", async (t) => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-progress-"));
  t.mock.property(process, "env", { ...process.env, VERIFY_DOMAIN_TIMEOUT_SECS: "1", CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "60", CEZAR_DOMAIN_HARD_CEILING_SECS: "120" });
  try {
    const ran = await runCommand(dir, { name: "progressing", entry: { command: ticking(10), tap: false }, index: 0 }, join(dir, "run"));
    const log = readFileSync(ran.logPath, "utf8");
    assert.equal(ran.status, 0);
    assert.ok(!ran.exceeded, `a progressing domain must not be exceeded: ${log}`);
    assert.match(log, /^# deadline: 1s reached with progress in the last 60s — deferring the kill to the 120s hard ceiling$/m);
    assert.ok((log.match(/^tick$/gm) || []).length >= 5, `the ticks must survive in the log:\n${log}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a domain that keeps producing output past the hard ceiling is killed regardless of progress", async (t) => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-ceiling-"));
  t.mock.property(process, "env", { ...process.env, VERIFY_DOMAIN_TIMEOUT_SECS: "1", CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "60", CEZAR_DOMAIN_HARD_CEILING_SECS: "2" });
  try {
    const ran = await runCommand(dir, { name: "ceiling", entry: { command: ticking(60), tap: false }, index: 0 }, join(dir, "run"));
    const log = readFileSync(ran.logPath, "utf8");
    assert.equal(ran.status, 1);
    assert.equal(ran.exceeded.timeoutSecs, 2);
    assert.match(log, /^# deadline: the 2s hard ceiling passed, progress or not at \d+\.\d+s — killing the domain's process group \(SIGTERM\); the TAP above is partial$/m);
    assert.match(log, /^# signal close at \d+\.\d+s$/m, "the group kill must let close fire");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a domain that exits while a descendant holds its stdio is not called hung", async (t) => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-exited-"));
  t.mock.property(process, "env", { ...process.env, VERIFY_DOMAIN_TIMEOUT_SECS: "1", CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "1", VERIFY_DOMAIN_DRAIN_SECS: "4", CEZAR_DOMAIN_HARD_CEILING_SECS: "60" });
  try {
    const ran = await runCommand(dir, { name: "exited", entry: { command: "sleep 3 & printf 'tick\\n'; exit 0", tap: false }, index: 0 }, join(dir, "run"));
    const log = readFileSync(ran.logPath, "utf8");
    assert.equal(ran.status, 0, log);
    assert.equal(ran.exceeded, null, `a child that exited cleanly is not exceeded: ${log}`);
    assert.doesNotMatch(log, /^# deadline: hung /m, log);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a domain with no output but accruing CPU is not hung while it burns", { skip: !existsSync("/proc/self/stat") && "this platform has no procfs, so the watchdog reads no CPU ticks and a burning domain reads as silent" }, async (t) => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-cpuburn-"));
  t.mock.property(process, "env", { ...process.env, VERIFY_DOMAIN_TIMEOUT_SECS: "60", CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "1", CEZAR_DOMAIN_HARD_CEILING_SECS: "4" });
  try {
    const ran = await runCommand(dir, { name: "burning", entry: { command: BURNING, tap: false }, index: 0 }, join(dir, "run"));
    const log = readFileSync(ran.logPath, "utf8");
    assert.equal(ran.exceeded.timeoutSecs, 4);
    assert.match(log, /the 4s hard ceiling passed, progress or not/);
    assert.doesNotMatch(log, /^# deadline: hung /m, "a domain accruing CPU time is not hung");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});