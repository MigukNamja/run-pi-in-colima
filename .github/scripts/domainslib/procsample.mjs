import { readdirSync, readFileSync } from "node:fs";

export const CLOCK_TICKS_PER_SEC = 100;

function statOf(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return { pid, ppid: Number(fields[1]), pgrp: Number(fields[2]), ticks: Number(fields[11]) + Number(fields[12]) };
}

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
    try {
      procs.push(statOf(Number(entry)));
    } catch {
      continue;
    }
  }
  return procs;
}

export function groupCpuTicks(pgid, procs = readProcs()) {
  if (!procs) return null;
  const members = procs.filter((p) => p.pgrp === pgid);
  return members.length ? members.reduce((n, p) => n + p.ticks, 0) : null;
}

export function treeMembers(rootPid, procs) {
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
  if (!procs) return null;
  const members = treeMembers(rootPid, procs);
  return members.length ? members.reduce((n, p) => n + p.ticks, 0) : null;
}

const isTestFile = (a) => a.endsWith(".test.mjs");

export function testFilesIn(members) {
  const files = [];
  for (const p of members) {
    try {
      const args = readFileSync(`/proc/${p.pid}/cmdline`, "utf8").split("\0");
      args.filter(isTestFile).forEach((a) => files.push(a));
    } catch {
      continue;
    }
  }
  return files;
}
