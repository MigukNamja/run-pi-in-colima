import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

export const CLOCK_TICKS_PER_SEC = 100;

export const PS_COLUMNS = "pid=,ppid=,pgid=,stat=,time=,command=";
const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s*(.*)$/;
const PS_TIME = /^(\d+):(\d+\.\d+)$/;

export function parsePs(text) {
  const procs = [];
  for (const line of String(text).split("\n")) {
    const m = PS_ROW.exec(line);
    if (!m) continue;
    const t = PS_TIME.exec(m[5]);
    if (!t) continue;
    const pid = Number(m[1]);
    const pgrp = Number(m[3]);
    const ticks = Math.round((Number(t[1]) * 60 + Number(t[2])) * CLOCK_TICKS_PER_SEC);
    assert(
      Number.isInteger(pid) && Number.isInteger(pgrp),
      `the ps row gave pid=${m[1]} and pgid=${m[3]}; the tree walk and the group match compare these two, and a NaN drops the process from every reading — a shard still working would then be reported as silent`,
    );
    assert(
      Number.isFinite(ticks),
      `the ps row gave ${ticks} CPU ticks for pid ${m[1]}; the watchdog adds them up and compares against the previous reading, and a NaN there reads as no progress forever`,
    );
    procs.push({
      pid,
      ppid: Number(m[2]),
      pgrp,
      state: m[4],
      ticks,
      cmd: m[6],
    });
  }
  return procs;
}

function darwinReadProcs() {
  let run;
  try {
    run = spawnSync("/bin/ps", ["-A", "-ww", "-o", PS_COLUMNS], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
  if (run.status !== 0 || typeof run.stdout !== "string") return null;
  const procs = parsePs(run.stdout);
  assert(
    Array.isArray(procs),
    `darwinReadProcs is the darwin half of readProcs(), whose callers hand the table straight to treeMembers and groupCpuTicks; a non-array would throw inside the watchdog's sample step instead of reporting`,
  );
  assert(
    run.stdout.trim() === "" || procs.length > 0,
    `/bin/ps exited 0 and printed ${run.stdout.length} bytes, but not one row parsed; an empty table is indistinguishable from "nothing is running", and a shard still working would be reported as silent — the column list or PS_ROW has drifted`,
  );
  return procs;
}

export function readProcs() {
  if (process.platform === "darwin") return darwinReadProcs();
  let entries;
  try {
    entries = readdirSync("/proc");
  } catch {
    return null;
  }
  const procs = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let stat;
    try {
      stat = readFileSync(`/proc/${entry}/stat`, "utf8");
    } catch {
      continue;
    }
    const cut = stat.lastIndexOf(")") + 2;
    const fields = stat.substring(cut).split(" ");
    const ppid = Number(fields[1]);
    const pgrp = Number(fields[2]);
    const ticks = Number(fields[11]) + Number(fields[12]);
    assert(
      Number.isInteger(ppid) && Number.isInteger(pgrp),
      `/proc/${entry}/stat gave ppid=${ppid} and pgrp=${pgrp}; the tree walk and the group match compare these two, and a NaN drops the process from every reading — a shard still working would then be reported as silent`,
    );
    assert(
      Number.isFinite(ticks),
      `/proc/${entry}/stat gave ${ticks} CPU ticks; the watchdog adds them up and compares against the previous reading, and a NaN there reads as no progress forever`,
    );
    let cmd = "";
    try {
      cmd = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
    } catch {
      cmd = "";
    }
    procs.push({ pid: Number(entry), ppid, pgrp, ticks, cmd });
  }
  return procs;
}

export function groupCpuTicks(pgid, procs = readProcs()) {
  assert(
    Number.isInteger(pgid) && pgid > 0,
    `groupCpuTicks matches members on pgrp === ${pgid}, which is the pid the caller spawned; a non-pid would match no member and the group's CPU would read as nothing, so a working run looks hung`,
  );
  assert(
    procs === null || Array.isArray(procs),
    `the table is ${typeof procs}, and readProcs() answers either the process table or null when /proc could not be read; anything else would throw inside the progress check's interval`,
  );
  if (!procs) return null;
  const members = procs.filter((p) => p.pgrp === pgid);
  return members.length ? members.reduce((n, p) => n + p.ticks, 0) : null;
}

export function treeMembers(rootPid, procs) {
  assert(
    Array.isArray(procs),
    `treeMembers walks ${typeof procs}, and its caller reads /proc once and hands the same table to every shard; a null table would throw where the caller means "no reading yet"`,
  );
  assert(
    Number.isInteger(rootPid) && rootPid > 0,
    `the tree is rooted on pid ${rootPid}; an id that is not a pid matches no parent, so the shard's whole tree reads as empty and its CPU as zero`,
  );
  const inTree = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of procs) {
      if (inTree.has(p.pid) || !(inTree.has(p.ppid) || p.pgrp === rootPid)) continue;
      inTree.add(p.pid);
      grew = true;
    }
  }
  return procs.filter((p) => inTree.has(p.pid));
}

export function treeCpuTicks(rootPid, procs = readProcs()) {
  assert(
    Number.isInteger(rootPid) && rootPid > 0,
    `treeCpuTicks totals the tree under pid ${rootPid}; an id that is not a pid roots the tree on nothing and the shard reports no CPU at all`,
  );
  assert(
    procs === null || Array.isArray(procs),
    `the table is ${typeof procs}, and the watchdog samples once per tick and passes the same readProcs() answer to every shard it watches`,
  );
  if (!procs) return null;
  const members = treeMembers(rootPid, procs);
  return members.length ? members.reduce((n, p) => n + p.ticks, 0) : null;
}

export function testFilesIn(members) {
  assert(
    Array.isArray(members),
    `testFilesIn reads the cmdline of each member it was handed, and the shard watchdog hands it the tree of the shard it is about to kill — a non-array would throw in the sample step instead of reporting`,
  );
  assert(
    members.every((m) => Number.isInteger(m?.pid)),
    `every member must carry the pid whose cmdline names the test file; one without it would be read as /proc/undefined/cmdline and skipped in silence`,
  );
  const files = [];
  for (const p of members) {
    let args;
    try {
      args = readFileSync(`/proc/${p.pid}/cmdline`, "utf8").split("\0");
    } catch {
      const cmd = p.cmd;
      args = typeof cmd === "string" ? cmd.split(/\s+/) : [];
    }
    for (const arg of args) {
      if (arg.endsWith(".test.mjs")) files.push(arg);
    }
  }
  return files;
}
