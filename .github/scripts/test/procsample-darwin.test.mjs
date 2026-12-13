import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { CLOCK_TICKS_PER_SEC, PS_COLUMNS, groupCpuTicks, parsePs, testFilesIn, treeMembers } from "../domainslib/procsample.mjs";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "../../../harness/fixtures/procsample/darwin-ps.txt");
const captured = () => readFileSync(FIXTURE, "utf8");

const row = (line) => {
  const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
  assert.ok(m, `the fixture row is not the shape the parser reads: ${line}`);
  return m;
};

test("the darwin parser reads the ps columns this repo actually asks for", () => {
  assert.equal(PS_COLUMNS, "pid=,ppid=,pgid=,stat=,time=,command=");
});

test("every well-formed row of the captured darwin table parses", () => {
  const procs = parsePs(captured());
  assert.ok(procs.length > 20, `only ${procs.length} rows parsed from a table that must carry the whole machine`);
  const shaped = captured().split("\n").filter((l) => /^\s*\d+\s+\d+\s+\d+\s+\S+\s+\d+:\d+\.\d+\s/.test(l));
  assert.equal(procs.length, shaped.length, "a shaped row was dropped, or an unshaped one was kept");
  for (const p of procs) {
    assert.ok(Number.isInteger(p.pid) && p.pid > 0);
    assert.ok(Number.isInteger(p.ppid));
    assert.ok(Number.isInteger(p.pgrp));
    assert.match(p.state, /^[A-Z][+<s]?$/);
  }
});

test("launchd parses to the row the capture shows for it", () => {
  const [launchd] = parsePs(captured()).filter((p) => p.ppid === 0);
  assert.equal(launchd.pgrp, launchd.pid);
  assert.equal(launchd.state, "Ss");
  assert.match(launchd.cmd, /launchd$/);
});

test("cpu time converts to ticks, including minutes past sixty", () => {
  const procs = parsePs(captured());
  const long = procs.find((p) => /WindowServer/.test(p.cmd));
  assert.ok(long, "the capture carries a long-running process whose minutes pass 60");
  const m = /^\s*\d+\s+\d+\s+\d+\s+\S+\s+(\d+):(\d+\.\d+)/.exec(
    captured().split("\n").find((l) => /WindowServer/.test(l)),
  );
  assert.equal(long.ticks, Math.round((Number(m[1]) * 60 + Number(m[2])) * CLOCK_TICKS_PER_SEC));
  assert.ok(long.ticks > 60 * 60 * CLOCK_TICKS_PER_SEC, "a process over an hour of cpu must not wrap");
});

test("an argv ps escaped newlines in stays inside its one row", () => {
  const line = captured().split("\n").find((l) => l.includes("\\012"));
  assert.ok(line, "the capture carries an argv ps escaped newlines in");
  assert.match(line, /\\012/);
  const procs = parsePs(captured());
  assert.equal(procs.filter((p) => p.cmd.includes("\\012")).length, 1);
});

test("a row the format does not describe is skipped rather than guessed at", () => {
  const procs = parsePs(["  1  0  1 Ss  0:01.00 /sbin/launchd", "garbage", "", "  2 -  2 Ss  0:01.00 x", "  3  1  3 Ss  n/a x"]);
  assert.equal(procs.length, 1);
  assert.equal(procs[0].pid, 1);
});

test("the tree walk and the group sum work off parsed rows, not off /proc", () => {
  const procs = [
    { pid: 10, ppid: 1, pgrp: 10, state: "Ss", ticks: 100, cmd: "node shard.mjs" },
    { pid: 11, ppid: 10, pgrp: 10, state: "S", ticks: 250, cmd: "node worker.mjs" },
    { pid: 12, ppid: 1, pgrp: 12, state: "S", ticks: 999, cmd: "unrelated" },
  ];
  assert.deepEqual(treeMembers(10, procs).map((p) => p.pid).sort(), [10, 11]);
  assert.equal(groupCpuTicks(10, procs), 350);
  assert.equal(groupCpuTicks(99, procs), null);
});

test("test files are found from the ps command when /proc cannot answer", () => {
  const members = [{ pid: 999999, cmd: "node --test /tree/.github/scripts/test/domainprogress.test.mjs" }];
  assert.deepEqual(testFilesIn(members), ["/tree/.github/scripts/test/domainprogress.test.mjs"]);
  assert.deepEqual(testFilesIn([{ pid: 999998 }]), []);
});

test("rows the capture could not show are constructed, and labelled as such", () => {
  const constructed = [
    "  4242  4241  4241 Z+     0:00.10 (node)",
    '  4243  4241  4241 S+     0:00.20 node /tmp/a dir with spaces/x.test.mjs',
  ].join("\n");
  const procs = parsePs(constructed);
  assert.equal(procs.length, 2, "a defunct row and a spaced path must both survive the parser");
  assert.equal(procs[0].state, "Z+", "a defunct pid keeps its flag suffix");
  assert.equal(procs[1].cmd, "node /tmp/a dir with spaces/x.test.mjs", "the command column keeps its spaces");
});

test("a pid the table does not carry reads as absent, not as an error", () => {
  const procs = parsePs(captured());
  assert.deepEqual(treeMembers(2 ** 31 - 1, procs), []);
  assert.equal(groupCpuTicks(2 ** 31 - 1, procs), null);
});

test("the captured fixture is the real capture and says what it does not contain", () => {
  const text = captured();
  assert.match(text, /captured .* on Darwin arm64/);
  assert.match(text, /VERBATIM capture/);
  assert.match(text, /no zombie was live at capture time/, "the gaps must stay named beside the data");
  assert.ok(text.split("\n").every((l) => !/\bgh[pousr]_[A-Za-z0-9]{20,}/.test(l)), "no credential-shaped token belongs in a fixture");
});
