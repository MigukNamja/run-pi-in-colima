import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { activityBetween } from "../../src/watchdogtree.mjs";
import { parseStat } from "../../src/watchdogproc.mjs";
import { sampleTree } from "../../src/watchdog-sample.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

const ROOT = join(import.meta.dirname, "..", "..");

const FIXTURE_AT_MS = 1_700_000_000_000;

function statLine({ pid, comm, state = "S", ppid = 1, utime = 10, stime = 5, starttime = 100 }) {
  const rest = new Array(22).fill("0");
  rest[0] = state;
  rest[1] = String(ppid);
  rest[11] = String(utime);
  rest[12] = String(stime);
  rest[19] = String(starttime);
  return `${pid} (${comm}) ${rest.join(" ")}`;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "watchdog-proc-"));
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "out.log"), "verifying\n");
  const proc = join(root, "proc");
  mkdirSync(proc, { recursive: true });
  writeFileSync(join(proc, "uptime"), "1000.00 2000.00\n");
  const agent = join(proc, "123");
  const child = join(proc, "124");
  const entry = join(proc, "1");
  for (const dir of [agent, child, entry]) {
    mkdirSync(dir);
    mkdirSync(join(dir, "fd"));
  }
  writeFileSync(join(agent, "stat"), statLine({ pid: 123, comm: "pi", utime: 50, stime: 10 }));
  writeFileSync(join(agent, "cmdline"), "pi\0-p\0--mode\0json\0--model\0x\0");
  writeFileSync(join(agent, "io"), "read_bytes: 10\nwrite_bytes: 20\n");
  symlinkSync(work, join(agent, "cwd"));
  writeFileSync(join(child, "stat"), statLine({ pid: 124, comm: "bash", ppid: 123, utime: 7 }));
  writeFileSync(join(child, "cmdline"), "bash\0-c\0npm run verify\0");
  writeFileSync(join(child, "io"), "read_bytes: 1\nwrite_bytes: 4096\n");
  symlinkSync(join(work, "out.log"), join(child, "fd", "1"));
  writeFileSync(join(entry, "stat"), statLine({ pid: 1, comm: "node", ppid: 0, starttime: 1 }));
  writeFileSync(join(entry, "cmdline"), "node\0entrypoint\0");
  const at = new Date(FIXTURE_AT_MS);
  for (const dirent of readdirSync(root, { recursive: true, withFileTypes: true })) {
    utimesSync(join(dirent.parentPath, dirent.name), at, at);
  }
  return { root, proc, work };
}

test("#700: /proc stat parsing survives spaces and parentheses in comm", () => {
  const parsed = parseStat(statLine({ pid: 42, comm: "my (pi) proc", ppid: 7, utime: 3, stime: 4 }));
  assert.equal(parsed.pid, 42);
  assert.equal(parsed.comm, "my (pi) proc");
  assert.equal(parsed.ppid, 7);
  assert.equal(parsed.cpuTicks, 7);
});

test("#700: a malformed stat line is refused, not guessed", () => {
  assert.equal(parseStat("not a stat line"), null);
  assert.equal(parseStat("42 (x) S 1 0"), null);
});

test("#700: sampleTree reports the agent tree, its open files and no false activity on a static fixture", async () => {
  const { root, proc, work } = fixture();
  try {
    const snap = await sampleTree({ procRoot: proc, worktree: work, sampleMs: 0, hz: 100, now: () => FIXTURE_AT_MS });
    assert.equal(snap.ok, true);
    assert.equal(snap.agentFound, true);
    assert.deepEqual(snap.agentPids, [123]);
    assert.deepEqual(snap.processes.map((p) => p.pid).sort(), [123, 124]);
    assert.equal(snap.processes.find((p) => p.pid === 123).role, "agent");
    assert.equal(snap.processes.find((p) => p.pid === 124).role, "descendant");
    assert.equal(snap.active, false);
    assert.ok(snap.fdFiles.some((f) => f.path === join(work, "out.log")), "the child's stdout target is in the evidence");
    assert.ok(snap.newestFiles.some((f) => f.path === join(work, "out.log")), "recent worktree files are in the evidence");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#700: when the agent is gone the container tree is still recorded and the reading says so", async () => {
  const { root, proc, work } = fixture();
  try {
    rmSync(join(proc, "123"), { recursive: true });
    rmSync(join(proc, "124"), { recursive: true });
    const snap = await sampleTree({ procRoot: proc, worktree: work, sampleMs: 0, hz: 100, now: () => FIXTURE_AT_MS });
    assert.equal(snap.agentFound, false);
    assert.deepEqual(snap.processes.map((p) => p.pid), [1]);
    assert.equal(snap.processes[0].role, "container");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#700: CPU and write deltas are computed from two reads in clock ticks and bytes", () => {
  const before = [
    { pid: 124, cpuTicks: 10, ioWriteBytes: 100 },
    { pid: 125, cpuTicks: 3, ioWriteBytes: 7 },
  ];
  const after = [
    { pid: 124, cpuTicks: 15, ioWriteBytes: 4196 },
    { pid: 125, cpuTicks: 3, ioWriteBytes: 7 },
  ];
  const rows = activityBetween(before, after, 100);
  assert.deepEqual(rows[0], { pid: 124, cpuMsDelta: 50, writeBytesDelta: 4096 });
  assert.deepEqual(rows[1], { pid: 125, cpuMsDelta: 0, writeBytesDelta: 0 });
});

test("#700: the sampler CLI answers one JSON record and needs no docker", () => {
  const { root, proc, work } = fixture();
  try {
    const r = spawnSync(
      process.execPath,
      [join(ROOT, "src", "watchdog-sample.mjs"), "--proc-root", proc, "--worktree", work, "--sample-ms", "0", "--hz", "100"],
      { encoding: "utf8", timeout: spawnBackstopMs() },
    );
    assert.equal(r.status, 0, r.stderr);
    const record = JSON.parse(r.stdout.trim());
    assert.equal(record.ok, true);
    assert.equal(record.agentFound, true);
    assert.equal(record.processes.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
