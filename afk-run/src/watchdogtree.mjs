import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_HZ, MAX_CMD_CHARS, MAX_ERRORS, MAX_FILES, MAX_PROCESSES, MAX_SCAN_ENTRIES, SKIP_DIRS, bounded, parseIo, parseStat, readCmdline, readCwd, readFdTargets, readUptime, statSafe } from "./watchdogproc.mjs";

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function processOf(pid, dir, uptime, hz, errors) {
  let stat;
  try {
    stat = parseStat(readText(join(dir, "stat")));
  } catch {
    return null;
  }
  if (!stat || stat.pid !== pid) return null;
  const io = parseIo(readText(join(dir, "io")));
  return {
    pid,
    ppid: stat.ppid,
    state: stat.state,
    cmd: bounded(readCmdline(join(dir, "cmdline")) || stat.comm, MAX_CMD_CHARS),
    cwd: readCwd(join(dir, "cwd")),
    elapsedSecs: Math.max(0, uptime - stat.starttime / hz),
    cpuTicks: stat.utime + stat.stime,
    ioWriteBytes: io.write_bytes ?? 0,
    ioReadBytes: io.read_bytes ?? 0,
    fdFiles: readFdTargets(join(dir, "fd"), errors),
  };
}

export function readProcesses({ procRoot, hz, errors }) {
  const uptime = readUptime(procRoot);
  let pids;
  try {
    pids = readdirSync(procRoot).filter((name) => /^\d+$/.test(name)).map(Number);
  } catch (e) {
    throw new Error(`${procRoot} is not readable: ${e?.message ?? e}`);
  }
  const processes = [];
  for (const pid of pids) {
    if (processes.length >= MAX_PROCESSES) break;
    const process = processOf(pid, join(procRoot, String(pid)), uptime, hz, errors);
    if (process) processes.push(process);
  }
  return { uptime, processes };
}

export function agentPids(processes) {
  return processes
    .filter((p) => p.state !== "Z" && /(^|[\s/])pi(?=\s|$)/.test(p.cmd) && p.cmd.includes("--mode json"))
    .map((p) => p.pid);
}

export function treeOf(processes, roots) {
  const children = new Map();
  for (const p of processes) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p.pid);
  }
  const seen = new Set();
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    for (const child of children.get(pid) ?? []) queue.push(child);
  }
  return seen;
}

function scannedEntry(dir, entry, lookbackMs, nowMs) {
  if (entry.isSymbolicLink()) return null;
  const full = join(dir, entry.name);
  if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? null : { dir: full };
  if (!entry.isFile()) return null;
  const s = statSafe(full);
  if (!s || nowMs - s.mtimeMs > lookbackMs) return null;
  return { file: { path: full, size: s.size, mtimeMs: Math.round(s.mtimeMs) } };
}

export function recentFilesInTree(path, lookbackMs, nowMs) {
  const out = [];
  let entries = 0;
  const stack = [resolve(path)];
  while (stack.length > 0 && entries < MAX_SCAN_ENTRIES) {
    const dir = stack.pop();
    let listing;
    try {
      listing = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of listing) {
      entries++;
      if (entries >= MAX_SCAN_ENTRIES) break;
      const found = scannedEntry(dir, entry, lookbackMs, nowMs);
      if (!found) continue;
      if (found.dir) stack.push(found.dir);
      else out.push(found.file);
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_FILES);
}

export function activityBetween(first, second, hz = DEFAULT_HZ) {
  const before = new Map(first.map((p) => [p.pid, p]));
  const rows = [];
  for (const p of second) {
    const prev = before.get(p.pid);
    if (!prev) continue;
    rows.push({
      pid: p.pid,
      cpuMsDelta: Math.round(((p.cpuTicks - prev.cpuTicks) * 1000) / hz),
      writeBytesDelta: Math.max(0, p.ioWriteBytes - prev.ioWriteBytes),
    });
  }
  return rows;
}
