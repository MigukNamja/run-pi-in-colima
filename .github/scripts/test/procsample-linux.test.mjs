import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readProcs, testFilesIn } from "../domainslib/procsample.mjs";

const NO_PROC =
  process.platform !== "linux" &&
  "the sampler walks /proc only on linux and this file is the /proc half; on darwin readProcs runs ps and every row below would come from parsePs, which has carried cmd all along";

const GONE_PID = 2 ** 31 - 1;

const sample = () => {
  const procs = readProcs();
  assert.ok(Array.isArray(procs), `readProcs() answered ${procs === null ? "null" : typeof procs} on a host with /proc; the watchdog hands this table to treeMembers and groupCpuTicks, and anything that is not an array throws in the sample step instead of reporting`);
  assert.ok(procs.length > 0, `the host has /proc and readProcs() listed no process at all, not even the one calling; an empty table reads as "nothing is running" and a shard still working is reported as silent`);
  for (const p of procs) {
    assert.ok(Number.isInteger(p.pid) && p.pid > 0, `a sampled row carries pid ${JSON.stringify(p.pid)}; the tree walk and the group match compare these two, and a non-pid drops the process from every reading`);
    assert.equal(typeof p.cmd, "string", `a sampled row for pid ${p.pid} carries cmd ${JSON.stringify(p.cmd)}, not a string; testFilesIn splits it as a command line, and a row without one contributes no test file to the shard report`);
  }
  return procs;
};

test("every row the linux sampler builds carries the command its process runs", { skip: NO_PROC }, () => {
  const procs = sample();
  const [self] = procs.filter((p) => p.pid === process.pid);
  assert.ok(self, `the table listed ${procs.length} processes and not the pid calling it; the sampler skips a row whose stat read fails, so a missing self means the walk raced this process out of /proc`);
  assert.ok(self.cmd.includes("procsample-linux.test.mjs"), `the row for pid ${process.pid} — the process running this suite — carries "${self.cmd}", which names no test file; a command that does not carry the argv names no file the shard report can attribute`);
});

test("the test-file lookup falls back to a linux row's command when that pid's cmdline cannot be read", () => {
  const row = { pid: GONE_PID, ppid: 1, pgrp: GONE_PID, ticks: 12, cmd: "node --test /tree/.github/scripts/test/procsample-linux.test.mjs" };
  assert.deepEqual(testFilesIn([row]), ["/tree/.github/scripts/test/procsample-linux.test.mjs"], "a row shaped like the linux sampler's output, for a pid whose /proc/<pid>/cmdline cannot be read, contributed no test file; that is the race the shard watchdog hits when it samples a tree it is about to kill, and the row's own command is the fallback that must answer it");
  const rowWithoutCmd = { pid: GONE_PID, ppid: 1, pgrp: GONE_PID, ticks: 12 };
  assert.deepEqual(testFilesIn([rowWithoutCmd]), [], "the lookup must still answer an empty list for a row that carries no command, or the fallback would be inventing files");
});

test("sampling a tree that is dying never throws and never yields a half row", { skip: NO_PROC }, async () => {
  const closed = Array.from({ length: 6 }, () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60);"], { stdio: "ignore" });
    return new Promise((done) => child.on("close", done));
  });
  for (let i = 0; i < 12; i++) {
    sample();
    await new Promise((r) => setTimeout(r, 10));
  }
  await Promise.all(closed);
});
