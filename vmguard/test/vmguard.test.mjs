import { test } from "node:test";
import assert from "node:assert/strict";
import { CAP_RETRY_MS, CONTAINER_MEMORY, CONTAINER_MEMORY_BYTES, SAMPLE_INTERVAL_MS, STATS_FORMAT, startVmGuard } from "../src/vmguard.mjs";
import { ID, vmguardFakeDocker, readRecords, startGuard, withLog } from "./lib/vmguard-harness.mjs";

test("a first tick caps the discovered container, then samples it", () => {
  withLog((logPath) => {
    const docker = vmguardFakeDocker();
    const guard = startGuard(docker, logPath, { network: "rpi-run-1", autoStart: false });
    assert.equal(guard.tick(), true);
    const ps = docker.calls.find((a) => a[0] === "ps");
    assert.deepEqual(ps, ["ps", "--quiet", "--filter", "network=rpi-run-1", "--filter", "name=sandcastle-", "--format", "{{.ID}}"]);
    const update = docker.calls.find((a) => a[0] === "update");
    assert.deepEqual(update, ["update", "--memory", CONTAINER_MEMORY, "--memory-swap", CONTAINER_MEMORY, ID]);
    const stats = docker.calls.find((a) => a[0] === "stats");
    assert.deepEqual(stats, ["stats", "--no-stream", "--format", STATS_FORMAT, ID]);
    const events = readRecords(logPath).map((r) => r.event);
    assert.deepEqual(events, ["discover", "cap-applied", "stats"]);
    guard.stop();
  });
});

test("an already-capped container is never updated again and keeps being sampled", () => {
  withLog((logPath) => {
    const docker = vmguardFakeDocker({ memory: CONTAINER_MEMORY_BYTES });
    const guard = startGuard(docker, logPath, { autoStart: false });
    guard.tick();
    guard.tick();
    assert.equal(docker.calls.filter((a) => a[0] === "update").length, 0);
    assert.equal(docker.calls.filter((a) => a[0] === "stats").length, 2);
    const events = readRecords(logPath).map((r) => r.event);
    assert.deepEqual(events, ["discover", "cap-present", "stats", "stats"]);
    guard.stop();
  });
});

test("a stricter limit is left alone, a looser one is tightened", () => {
  withLog((logPath) => {
    const strict = vmguardFakeDocker({ memory: 1024 ** 3 });
    const a = startGuard(strict, logPath, { autoStart: false });
    a.tick();
    assert.equal(strict.calls.filter((c) => c[0] === "update").length, 0);
    a.stop();

    const loose = vmguardFakeDocker({ memory: 16 * 1024 ** 3 });
    const b = startGuard(loose, logPath, { autoStart: false });
    b.tick();
    assert.deepEqual(loose.calls.find((c) => c[0] === "update"), ["update", "--memory", CONTAINER_MEMORY, "--memory-swap", CONTAINER_MEMORY, ID]);
    b.stop();
  });
});

test("no container yet: nothing is capped, nothing throws, and the retry delay is used", async () => {
  await withLog(async (logPath) => {
    const docker = vmguardFakeDocker({ ids: [] });
    const delays = [];
    const setTimeoutFn = (fn, delay) => {
      delays.push(delay);
      if (delays.length <= 2) fn();
      return delays.length;
    };
    const clearTimeoutFn = () => {};
    const guard = startGuard(docker, logPath, {
      setTimeoutFn,
      clearTimeoutFn,
    });
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(delays.slice(0, 2), [0, CAP_RETRY_MS]);
    assert.equal(docker.calls.filter((c) => c[0] === "update").length, 0);
    assert.deepEqual(readRecords(logPath).map((r) => r.event), ["discover"]);
    guard.stop();
  });
});

test("an update failure is logged and retried on the next tick while sampling continues", () => {
  withLog((logPath) => {
    const docker = vmguardFakeDocker({ updateError: "cannot update" });
    const guards = [];
    const guard = startGuard(docker, logPath, { warn: (line) => guards.push(line), autoStart: false });
    assert.equal(guard.tick(), false);
    assert.equal(guard.tick(), false);
    assert.equal(docker.calls.filter((c) => c[0] === "update").length, 2);
    assert.equal(docker.calls.filter((c) => c[0] === "stats").length, 2);
    const events = readRecords(logPath).map((r) => r.event);
    assert.deepEqual(events, ["discover", "cap-failed", "stats", "cap-failed", "stats"]);
    assert.equal(guards.length, 2);
    guard.stop();
  });
});

test("several containers on the run network are each capped and sampled", () => {
  withLog((logPath) => {
    const second = "fedcba9876543210";
    const docker = vmguardFakeDocker({ ids: [ID, second] });
    const guard = startGuard(docker, logPath, { autoStart: false });
    assert.equal(guard.tick(), true);
    assert.deepEqual(docker.calls.filter((c) => c[0] === "update").map((c) => c.at(-1)), [ID, second]);
    assert.deepEqual(guard.cappedContainers(), [ID, second]);
    assert.deepEqual(docker.calls.find((c) => c[0] === "stats"), ["stats", "--no-stream", "--format", STATS_FORMAT, ID, second]);
    guard.stop();
  });
});

test("an unreadable memory value is a failed cap, not a false success", () => {
  withLog((logPath) => {
    const docker = vmguardFakeDocker({ memory: "unlimited" });
    const guard = startGuard(docker, logPath, { autoStart: false });
    assert.equal(guard.tick(), false);
    assert.equal(docker.calls.filter((c) => c[0] === "update").length, 0);
    assert.deepEqual(guard.cappedContainers(), []);
    guard.stop();
  });
});

test("stop clears the pending timer, is idempotent, and records the stop", () => {
  withLog((logPath) => {
    const docker = vmguardFakeDocker();
    const cleared = [];
    const setTimeoutFn = () => 7;
    const guard = startGuard(docker, logPath, {
      setTimeoutFn,
      clearTimeoutFn: (handle) => cleared.push(handle),
    });
    guard.stop();
    guard.stop();
    assert.deepEqual(cleared, [7]);
    assert.ok(readRecords(logPath).some((r) => r.event === "stopped"));
    assert.equal(docker.calls.length, 0);
  });
});

test("the startVmGuard options carry the module's own tunables as fallbacks", () => {
  const docker = vmguardFakeDocker();
  const guard = startVmGuard({ network: "net", logPath: "", run: docker.run, warn: () => {}, autoStart: false });
  assert.equal(typeof guard.tick(), "boolean");
  assert.ok(guard.runId.length > 0);
  guard.stop();
});
