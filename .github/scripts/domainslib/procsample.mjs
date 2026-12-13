import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

export const CLOCK_TICKS_PER_SEC = 100;

export function readProcs() {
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
    procs.push({ pid: Number(entry), ppid, pgrp, ticks });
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
    try {
      const args = readFileSync(`/proc/${p.pid}/cmdline`, "utf8").split("\0");
      for (const arg of args) {
        if (arg.endsWith(".test.mjs")) files.push(arg);
      }
    } catch {
      continue;
    }
  }
  return files;
}
