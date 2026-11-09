import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CAP_RETRY_MS,
  CONTAINER_MEMORY,
  CONTAINER_MEMORY_BYTES,
  SAMPLE_INTERVAL_MS,
  STATS_FORMAT,
  parseStatsLines,
  startVmGuard,
} from "../src/vmguard.mjs";

const ID = "0123456789abcdef";
const STATS_LINE = `${ID}|sandcastle-0123456789abcdef|1.2GiB / 4GiB|30.00%|12.34%|42`;

function fakeDocker(overrides = {}) {
  const calls = [];
  const state = { ids: [ID], memory: 0, updated: new Set(), ...overrides };
  const baseline = (id) => (typeof state.memory === "function" ? state.memory(id) : state.memory);
  const run = (args) => {
    calls.push(args);
    const key = `${args[0]} ${args[1] ?? ""}`.trim();
    if (key === "ps --quiet") {
      if (state.psError) return { status: 1, stdout: "", stderr: state.psError };
      return { status: 0, stdout: state.ids.map((id) => `${id}\n`).join(""), stderr: "" };
    }
    if (key === "inspect --format") {
      if (state.inspectError) return { status: 1, stdout: "", stderr: state.inspectError };
      const id = args.at(-1);
      const value = state.updated.has(id) ? CONTAINER_MEMORY_BYTES : baseline(id);
      return { status: 0, stdout: `${value}\n`, stderr: "" };
    }
    if (key === "update --memory") {
      if (state.updateError) return { status: 1, stdout: "", stderr: state.updateError };
      state.updated.add(args.at(-1));
      return { status: 0, stdout: "", stderr: "" };
    }
    if (key === "stats --no-stream") {
      if (state.statsError) return { status: 1, stdout: "", stderr: state.statsError };
      return { status: 0, stdout: (state.stats ?? `${STATS_LINE}\n`), stderr: "" };
    }
    return { status: 1, stdout: "", stderr: `unexpected docker call: ${args.join(" ")}` };
  };
  return { run, calls, state };
}

function withLog(fn) {
  const dir = mkdtempSync(join(tmpdir(), "vmguard-test-"));
  try {
    return fn(join(dir, "logs", "vmguard.jsonl"), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function readRecords(logPath) {
  try {
    return readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

test("parseStatsLines reads docker stats rows and skips malformed output", () => {
  assert.deepEqual(parseStatsLines(STATS_LINE), [
    { container: ID, name: "sandcastle-0123456789abcdef", memUsage: "1.2GiB / 4GiB", memPerc: "30.00%", cpuPerc: "12.34%", pids: "42" },
  ]);
  assert.deepEqual(parseStatsLines("garbage\n\n|<broken|"), []);
  assert.deepEqual(parseStatsLines(""), []);
});

test("a first tick caps the discovered container, then samples it", () => {
  withLog((logPath) => {
    const docker = fakeDocker();
    const guard = startVmGuard({ network: "rpi-run-1", logPath, run: docker.run, autoStart: false, warn: () => {} });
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
    const docker = fakeDocker({ memory: CONTAINER_MEMORY_BYTES });
    const guard = startVmGuard({ network: "net", logPath, run: docker.run, autoStart: false, warn: () => {} });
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
    const strict = fakeDocker({ memory: 1024 ** 3 });
    const a = startVmGuard({ network: "net", logPath, run: strict.run, autoStart: false, warn: () => {} });
    a.tick();
    assert.equal(strict.calls.filter((c) => c[0] === "update").length, 0);
    a.stop();

    const loose = fakeDocker({ memory: 16 * 1024 ** 3 });
    const b = startVmGuard({ network: "net", logPath, run: loose.run, autoStart: false, warn: () => {} });
    b.tick();
    assert.deepEqual(loose.calls.find((c) => c[0] === "update"), ["update", "--memory", CONTAINER_MEMORY, "--memory-swap", CONTAINER_MEMORY, ID]);
    b.stop();
  });
});

test("no container yet: nothing is capped, nothing throws, and the retry delay is used", () => {
  withLog((logPath) => {
    const docker = fakeDocker({ ids: [] });
    const delays = [];
    const guard = startVmGuard({
      network: "net",
      logPath,
      run: docker.run,
      warn: () => {},
      setTimeoutFn: (fn, delay) => {
        delays.push(delay);
        if (delays.length <= 2) fn();
        return delays.length;
      },
      clearTimeoutFn: () => {},
    });
    assert.deepEqual(delays.slice(0, 2), [0, CAP_RETRY_MS]);
    assert.equal(docker.calls.filter((c) => c[0] === "update").length, 0);
    assert.deepEqual(readRecords(logPath).map((r) => r.event), ["discover"]);
    guard.stop();
  });
});

test("the schedule settles on the sample interval once the container is capped", () => {
  withLog((logPath) => {
    const delays = [];
    const docker = fakeDocker({ ids: [] });
    let discovery = 0;
    const guard = startVmGuard({
      network: "net",
      logPath,
      run: (args) => {
        if (args[0] === "ps") {
          discovery += 1;
          const ids = discovery === 1 ? [] : [ID];
          return { status: 0, stdout: ids.map((id) => `${id}\n`).join(""), stderr: "" };
        }
        return docker.run(args);
      },
      warn: () => {},
      setTimeoutFn: (fn, delay) => {
        delays.push(delay);
        if (delays.length <= 3) fn();
        return delays.length;
      },
      clearTimeoutFn: () => {},
    });
    assert.deepEqual(delays.slice(0, 3), [0, CAP_RETRY_MS, SAMPLE_INTERVAL_MS]);
    guard.stop();
  });
});

test("an update failure is logged and retried on the next tick while sampling continues", () => {
  withLog((logPath) => {
    const docker = fakeDocker({ updateError: "cannot update" });
    const guards = [];
    const guard = startVmGuard({ network: "net", logPath, run: docker.run, autoStart: false, warn: (line) => guards.push(line) });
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

test("discovery, inspect and stats failures never throw and land in the log", () => {
  withLog((logPath) => {
    const psDown = fakeDocker({ psError: "daemon down" });
    const a = startVmGuard({ network: "net", logPath, run: psDown.run, autoStart: false, warn: () => {} });
    assert.equal(a.tick(), false);
    a.stop();

    const inspectDown = fakeDocker({ inspectError: "no such object" });
    const b = startVmGuard({ network: "net", logPath, run: inspectDown.run, autoStart: false, warn: () => {} });
    assert.equal(b.tick(), false);
    b.stop();

    const statsDown = fakeDocker({ statsError: "boom" });
    const c = startVmGuard({ network: "net", logPath, run: statsDown.run, autoStart: false, warn: () => {} });
    assert.equal(c.tick(), true);
    c.stop();

    const events = readRecords(logPath).map((r) => r.event);
    assert.deepEqual(events, ["discover-failed", "stopped", "discover", "cap-failed", "stats", "stopped", "discover", "cap-applied", "stats-failed", "stopped"]);
  });
});

test("several containers on the run network are each capped and sampled", () => {
  withLog((logPath) => {
    const second = "fedcba9876543210";
    const docker = fakeDocker({ ids: [ID, second] });
    const guard = startVmGuard({ network: "net", logPath, run: docker.run, autoStart: false, warn: () => {} });
    assert.equal(guard.tick(), true);
    assert.deepEqual(docker.calls.filter((c) => c[0] === "update").map((c) => c.at(-1)), [ID, second]);
    assert.deepEqual(guard.cappedContainers(), [ID, second]);
    assert.deepEqual(docker.calls.find((c) => c[0] === "stats"), ["stats", "--no-stream", "--format", STATS_FORMAT, ID, second]);
    guard.stop();
  });
});

test("a tick touches the log once: one mkdir and one append per tick, whatever the event count", () => {
  const second = "fedcba9876543210";
  const docker = fakeDocker({ ids: [ID, second] });
  const mkdirs = [];
  const appends = [];
  const guard = startVmGuard({
    network: "net",
    logPath: "/vmguard-counts/logs/vmguard.jsonl",
    run: docker.run,
    autoStart: false,
    warn: () => {},
    mkdirFn: (dir) => mkdirs.push(dir),
    appendFn: (path, text) => appends.push({ path, text }),
  });
  guard.tick();
  guard.tick();
  guard.stop();
  assert.deepEqual(mkdirs, ["/vmguard-counts/logs", "/vmguard-counts/logs", "/vmguard-counts/logs"], "one mkdir per write, never per event");
  assert.equal(appends.length, 3, "two ticks plus the stop record: three writes, not one per event");
  assert.deepEqual(
    appends.map(({ path }) => path),
    ["/vmguard-counts/logs/vmguard.jsonl", "/vmguard-counts/logs/vmguard.jsonl", "/vmguard-counts/logs/vmguard.jsonl"],
    "every write lands on the log path",
  );
  const events = appends.flatMap(({ text }) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line).event));
  assert.deepEqual(
    events,
    ["discover", "cap-applied", "cap-applied", "stats", "stats", "stopped"],
    "the batched writes carry the same records in the order the per-event writes produced",
  );
  for (const { text } of appends) assert.ok(text.endsWith("\n"), "each write carries whole JSONL lines");
});

test("an unreadable memory value is a failed cap, not a false success", () => {
  withLog((logPath) => {
    const docker = fakeDocker({ memory: "unlimited" });
    const guard = startVmGuard({ network: "net", logPath, run: docker.run, autoStart: false, warn: () => {} });
    assert.equal(guard.tick(), false);
    assert.equal(docker.calls.filter((c) => c[0] === "update").length, 0);
    assert.deepEqual(guard.cappedContainers(), []);
    guard.stop();
  });
});

test("stop clears the pending timer, is idempotent, and records the stop", () => {
  withLog((logPath) => {
    const docker = fakeDocker();
    const cleared = [];
    const guard = startVmGuard({
      network: "net",
      logPath,
      run: docker.run,
      warn: () => {},
      setTimeoutFn: () => 7,
      clearTimeoutFn: (handle) => cleared.push(handle),
    });
    guard.stop();
    guard.stop();
    assert.deepEqual(cleared, [7]);
    assert.ok(readRecords(logPath).some((r) => r.event === "stopped"));
    assert.equal(docker.calls.length, 0);
  });
});

test("an unwritable log path degrades to no logging instead of failing the run", () => {
  const docker = fakeDocker();
  const guard = startVmGuard({ network: "net", logPath: "/proc/vmguard-cannot-write.jsonl", run: docker.run, autoStart: false, warn: () => {} });
  assert.equal(guard.tick(), true);
  guard.stop();
});

test("no logPath records nothing", () => {
  const docker = fakeDocker();
  const guard = startVmGuard({ network: "net", run: docker.run, autoStart: false, warn: () => {} });
  assert.equal(guard.tick(), true);
  guard.stop();
  assert.equal(guard.logPath, "");
});
