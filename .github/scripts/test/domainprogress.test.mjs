import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { domainProgressWindowSecs, domainHardCeilingSecs } from "../domainslib/runone.mjs";

const TICK_SECS = 0.3;
const ticking = (secs) => `end=$((SECONDS + ${secs})); while [ "$SECONDS" -lt "$end" ]; do printf 'tick\\n'; sleep ${TICK_SECS}; done`;
const BURNING = "node -e 'const e = Date.now() + 8000; while (Date.now() < e) {}'";

test("a busy host's ceiling and window bounds are configurable and fall back to the defaults", () => {
  assert.equal(domainProgressWindowSecs({}), 300);
  assert.equal(domainProgressWindowSecs({ CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "7" }), 7);
  assert.equal(domainProgressWindowSecs({ CEZAR_DOMAIN_PROGRESS_WINDOW_SECS: "0" }), 300);
  assert.equal(domainHardCeilingSecs({}), 3600);
  assert.equal(domainHardCeilingSecs({ CEZAR_DOMAIN_HARD_CEILING_SECS: "9" }), 9);
  assert.equal(domainHardCeilingSecs({ CEZAR_DOMAIN_HARD_CEILING_SECS: "many" }), 3600);
});

test("a domain that keeps producing output is not killed at VERIFY_DOMAIN_TIMEOUT_SECS", async () => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-progress-"));
  process.env.VERIFY_DOMAIN_TIMEOUT_SECS = "1";
  process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS = "60";
  process.env.CEZAR_DOMAIN_HARD_CEILING_SECS = "120";
  try {
    const ran = await runCommand(dir, { name: "progressing", entry: { command: ticking(10), tap: false }, index: 0 }, join(dir, "run"));
    const log = readFileSync(ran.logPath, "utf8");
    assert.equal(ran.status, 0);
    assert.ok(!ran.exceeded, `a progressing domain must not be exceeded: ${log}`);
    assert.match(log, /^# deadline: 1s reached with progress in the last 60s — deferring the kill to the 120s hard ceiling$/m);
    assert.ok((log.match(/^tick$/gm) || []).length >= 5, `the ticks must survive in the log:\n${log}`);
  } finally {
    delete process.env.VERIFY_DOMAIN_TIMEOUT_SECS;
    delete process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS;
    delete process.env.CEZAR_DOMAIN_HARD_CEILING_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a domain that keeps producing output past the hard ceiling is killed regardless of progress", async () => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-ceiling-"));
  process.env.VERIFY_DOMAIN_TIMEOUT_SECS = "1";
  process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS = "60";
  process.env.CEZAR_DOMAIN_HARD_CEILING_SECS = "2";
  try {
    const ran = await runCommand(dir, { name: "ceiling", entry: { command: ticking(60), tap: false }, index: 0 }, join(dir, "run"));
    const log = readFileSync(ran.logPath, "utf8");
    assert.equal(ran.status, 1);
    assert.equal(ran.exceeded.timeoutSecs, 2);
    assert.match(log, /^# deadline: the 2s hard ceiling passed, progress or not at \d+\.\d+s — killing the domain's process group \(SIGTERM\); the TAP above is partial$/m);
    assert.match(log, /^# signal close at \d+\.\d+s$/m, "the group kill must let close fire");
  } finally {
    delete process.env.VERIFY_DOMAIN_TIMEOUT_SECS;
    delete process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS;
    delete process.env.CEZAR_DOMAIN_HARD_CEILING_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a domain that exits while a descendant holds its stdio is not called hung", async () => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-exited-"));
  process.env.VERIFY_DOMAIN_TIMEOUT_SECS = "1";
  process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS = "1";
  process.env.VERIFY_DOMAIN_DRAIN_SECS = "4";
  process.env.CEZAR_DOMAIN_HARD_CEILING_SECS = "60";
  try {
    const ran = await runCommand(dir, { name: "exited", entry: { command: "sleep 3 & printf 'tick\\n'; exit 0", tap: false }, index: 0 }, join(dir, "run"));
    const log = readFileSync(ran.logPath, "utf8");
    assert.equal(ran.status, 0, log);
    assert.equal(ran.exceeded, null, `a child that exited cleanly is not exceeded: ${log}`);
    assert.doesNotMatch(log, /^# deadline: hung /m, log);
  } finally {
    delete process.env.VERIFY_DOMAIN_TIMEOUT_SECS;
    delete process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS;
    delete process.env.VERIFY_DOMAIN_DRAIN_SECS;
    delete process.env.CEZAR_DOMAIN_HARD_CEILING_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a domain with no output but accruing CPU is not hung while it burns", { skip: !existsSync("/proc/self/stat") && "this platform has no procfs, so the watchdog reads no CPU ticks and a burning domain reads as silent" }, async () => {
  const { runCommand } = await import("../../../.github/scripts/domains.mjs");
  const dir = mkdtempSync(join(tmpdir(), "hb-cpuburn-"));
  process.env.VERIFY_DOMAIN_TIMEOUT_SECS = "60";
  process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS = "1";
  process.env.CEZAR_DOMAIN_HARD_CEILING_SECS = "4";
  try {
    const ran = await runCommand(dir, { name: "burning", entry: { command: BURNING, tap: false }, index: 0 }, join(dir, "run"));
    const log = readFileSync(ran.logPath, "utf8");
    assert.equal(ran.exceeded.timeoutSecs, 4);
    assert.match(log, /the 4s hard ceiling passed, progress or not/);
    assert.doesNotMatch(log, /^# deadline: hung /m, "a domain accruing CPU time is not hung");
  } finally {
    delete process.env.VERIFY_DOMAIN_TIMEOUT_SECS;
    delete process.env.CEZAR_DOMAIN_PROGRESS_WINDOW_SECS;
    delete process.env.CEZAR_DOMAIN_HARD_CEILING_SECS;
    rmSync(dir, { recursive: true, force: true });
  }
});
