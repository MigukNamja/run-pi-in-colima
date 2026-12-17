import { test } from "node:test";
import assert from "node:assert/strict";
import { CAP_RETRY_MS, SAMPLE_INTERVAL_MS, STATS_FORMAT, startVmGuard } from "../src/vmguard.mjs";
import * as entry from "../src/vmguard.mjs";
import { defaultRun, parseStatsLines } from "../src/vmguard-docker.mjs";
import { ID, STATS_LINE, vmguardFakeDocker, readRecords, startGuard, withLog } from "./lib/vmguard-harness.mjs";

test("parseStatsLines reads docker stats rows and skips malformed output", () => {
  assert.deepEqual(parseStatsLines(STATS_LINE), [
    { container: ID, name: "sandcastle-0123456789abcdef", memUsage: "1.2GiB / 6GiB", memPerc: "30.00%", cpuPerc: "12.34%", pids: "42" },
  ]);
  assert.deepEqual(parseStatsLines("garbage\n\n|<broken|"), []);
  assert.deepEqual(parseStatsLines(""), []);
  assert.equal(entry.parseStatsLines, parseStatsLines, "the entry re-exports the docker module's parser as one binding");
});

test("defaultRun is the real spawn seam: the result shape holds whether or not a docker CLI answers", () => {
  const r = defaultRun(["--version"]);
  assert.ok(Number.isInteger(r.status) && r.status >= 0, `status is the docker exit or the spawn-failure 1 (got ${r.status})`);
  assert.equal(typeof r.stdout, "string");
  assert.equal(typeof r.stderr, "string");
  assert.ok(
    r.status === 0 ? r.stderr === "" || r.stdout.length > 0 : r.stderr.length > 0 || r.stdout.length > 0,
    "a failing spawn carries its reason (the ENOENT message lands in stderr) — the guard never logs an empty failure",
  );
});

test("the schedule settles on the sample interval once the container is capped", async () => {
  await withLog(async (logPath) => {
    const delays = [];
    const docker = vmguardFakeDocker({ ids: [] });
    let discovery = 0;
    const setTimeoutFn = (fn, delay) => {
      delays.push(delay);
      if (delays.length <= 3) fn();
      return delays.length;
    };
    const clearTimeoutFn = () => {};
    const guard = startGuard(docker, logPath, {
      run: (args) => {
        if (args[0] === "ps") {
          discovery += 1;
          const ids = discovery === 1 ? [] : [ID];
          return { status: 0, stdout: ids.map((id) => `${id}\n`).join(""), stderr: "" };
        }
        return docker.run(args);
      },
      setTimeoutFn,
      clearTimeoutFn,
    });
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(delays.slice(0, 3), [0, CAP_RETRY_MS, SAMPLE_INTERVAL_MS]);
    guard.stop();
  });
});

test("discovery, inspect and stats failures never throw and land in the log", () => {
  withLog((logPath) => {
    const psDown = vmguardFakeDocker({ psError: "daemon down" });
    const a = startGuard(psDown, logPath, { autoStart: false });
    assert.equal(a.tick(), false);
    a.stop();

    const inspectDown = vmguardFakeDocker({ inspectError: "no such object" });
    const b = startGuard(inspectDown, logPath, { autoStart: false });
    assert.equal(b.tick(), false);
    b.stop();

    const statsDown = vmguardFakeDocker({ statsError: "boom" });
    const c = startGuard(statsDown, logPath, { autoStart: false });
    assert.equal(c.tick(), true);
    c.stop();

    const events = readRecords(logPath).map((r) => r.event);
    assert.deepEqual(events, ["discover-failed", "stopped", "discover", "cap-failed", "stats", "stopped", "discover", "cap-applied", "stats-failed", "stopped"]);
  });
});

test("a tick touches the log once: one mkdir and one append per tick, whatever the event count", () => {
  const second = "fedcba9876543210";
  const docker = vmguardFakeDocker({ ids: [ID, second] });
  const mkdirs = [];
  const appends = [];
  const appendFn = (path, text) => appends.push({ path, text });
  const options = {
    autoStart: false,
    mkdirFn: (dir) => mkdirs.push(dir),
    appendFn,
  };
  assert.equal(typeof options.mkdirFn, "function", "the guard reaches mkdirFn through the options object at write time, and no static call site references the fake, so the stub surface is asserted here and a dropped method turns every write into a silent no-op");
  const guard = startGuard(docker, "/vmguard-counts/logs/vmguard.jsonl", options);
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

test("malformed stats output records stats-unparsed instead of throwing out of the tick", () => {
  withLog((logPath) => {
    const docker = vmguardFakeDocker({ stats: "garbage\n\n|<broken|\n" });
    const guard = startGuard(docker, logPath, { autoStart: false });
    const everyCapped = guard.tick();
    assert.equal(everyCapped, true, `a malformed stats run still reports every container capped (got ${everyCapped})`);
    guard.stop();

    const events = readRecords(logPath).map((r) => r.event);
    assert.deepEqual(events, ["discover", "cap-applied", "stats-unparsed", "stopped"], `the tick records the unparsed batch and keeps going (got ${events.join(", ")})`);
  });
});

test("an unwritable log path degrades to no logging instead of failing the run", () => {
  const docker = vmguardFakeDocker();
  const guard = startGuard(docker, "/proc/vmguard-cannot-write.jsonl", { autoStart: false });
  assert.equal(guard.tick(), true);
  guard.stop();
});

test("no logPath records nothing", () => {
  const docker = vmguardFakeDocker();
  const guard = startGuard(docker, undefined, { autoStart: false });
  assert.equal(guard.tick(), true);
  guard.stop();
  assert.equal(guard.logPath, "");
});
