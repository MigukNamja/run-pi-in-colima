import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { DEFAULT_HZ, MAX_CMD_CHARS, MAX_ERRORS, MAX_FILES, MAX_PROCESSES, MAX_SCAN_ENTRIES, SKIP_DIRS, bounded, parseIo, parseStat, readCmdline, readCwd, readFdTargets, readUptime, statSafe } from "./watchdogproc.mjs";

function readText(dir, name) {
  assert(typeof name === "string" && name.length > 0, `readText reads ${JSON.stringify(dir)}/${name} as a /proc file's text, and an empty name would read the process directory itself instead of a file in it`);
  const full = resolve(dir, name);
  assert(full === dir || full.startsWith(dir + sep), `readText reads ${JSON.stringify(name)} resolved under ${JSON.stringify(dir)}, the process directory processOf builds from the proc root, and a name that resolves outside it is not that process's`);
  try {
    return readFileSync(full, "utf8");
  } catch {
    return "";
  }
}

function processOf({ pid, dir, uptime, hz, errors }) {
  assert(Number.isFinite(hz) && hz > 0, `processOf divides each process's starttime and tick delta by ${hz}, and the sampler's command line only checks that hz is a number, so a zero or negative hz would turn every elapsed time into an infinity`);
  assert(Array.isArray(errors), `processOf appends unreadable descriptor targets to ${typeof errors}, and readFdTargets pushes onto the one list sampleTree builds and caps`);
  let stat;
  try {
    stat = parseStat(readText(dir, "stat"));
  } catch {
    return null;
  }
  if (!stat || stat.pid !== pid) return null;
  const io = parseIo(readText(dir, "io"));
  return {
    pid,
    ppid: stat.ppid,
    state: stat.state,
    cmd: bounded(readCmdline(dir) || stat.comm, MAX_CMD_CHARS),
    cwd: readCwd(join(dir, "cwd")),
    elapsedSecs: Math.max(0, uptime - stat.starttime / hz),
    cpuTicks: stat.utime + stat.stime,
    ioWriteBytes: io.write_bytes ?? 0,
    ioReadBytes: io.read_bytes ?? 0,
    fdFiles: readFdTargets(join(dir, "fd"), errors),
  };
}

export function readProcesses({ procRoot, hz, errors }) {
  assert(typeof procRoot === "string" && procRoot.length > 0, `readProcesses censes ${JSON.stringify(procRoot)} for process directories, and an empty proc root would list the sampler's own working directory and read its files as processes`);
  assert(Array.isArray(errors), `readProcesses collects what it could not read into ${typeof errors}, and the sampler hands back that list as the errors field of its record`);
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
    const process = processOf({ pid, dir: join(procRoot, String(pid)), uptime, hz, errors });
    if (process) processes.push(process);
  }
  return { uptime, processes };
}

export function agentPids(processes) {
  assert(Array.isArray(processes), `agentPids censes ${typeof processes} for the runner processes, and the sampler hands it the process list of its second read`);
  assert(processes.every((p) => p?.cmd === undefined || typeof p.cmd === "string"), `agentPids matches ${JSON.stringify(processes.find((p) => typeof p?.cmd !== "string")?.cmd)} as a command line, and the matcher reads p.cmd directly, so a process without text would throw instead of being skipped`);
  return processes
    .filter((p) => p.state !== "Z" && /(^|[\s/])pi(?=\s|$)/.test(p.cmd) && p.cmd.includes("--mode json"))
    .map((p) => p.pid);
}

export function treeOf(processes, roots) {
  assert(Array.isArray(processes), `treeOf walks ${typeof processes} to build the parent-child map, and the sampler hands it the process list of its second read`);
  assert(Array.isArray(roots), `treeOf starts the descent from ${typeof roots}, which is spread into a queue, and a non-iterable root list would throw before a single descendant is seen`);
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
  assert(Number.isFinite(lookbackMs) && lookbackMs >= 0, `scannedEntry keeps a file whose age is within ${lookbackMs}ms of the sample, and the sampler's command line only checks that the lookback is a number, so a negative window would drop every file it walked`);
  assert(nowMs >= lookbackMs, `scannedEntry compares the sample clock ${nowMs} against a lookback window of ${lookbackMs}ms, and a now inside the window would keep files modified before the clock started`);
  if (entry.isSymbolicLink()) return null;
  const full = join(dir, entry.name);
  if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? null : { dir: full };
  if (!entry.isFile()) return null;
  const s = statSafe(full);
  if (!s || nowMs - s.mtimeMs > lookbackMs) return null;
  return { file: { path: full, size: s.size, mtimeMs: Math.round(s.mtimeMs) } };
}

export function recentFilesInTree(path, lookbackMs, nowMs) {
  assert(typeof path === "string" && path.length > 0, `recentFilesInTree walks ${JSON.stringify(path)}, and an empty path resolves to the sampler's working directory, which is the tree the walk exists to sample`);
  assert(Number.isFinite(lookbackMs) && lookbackMs >= 0, `recentFilesInTree passes the ${lookbackMs}ms window down to every entry it scans, and a negative window would return no recent file however fresh the tree is`);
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
  assert(Array.isArray(first) && Array.isArray(second), `activityBetween diffs ${typeof first} against ${typeof second}, and it maps the earlier read into a table before walking the later one`);
  assert(Number.isFinite(hz) && hz > 0, `activityBetween turns clock ticks into milliseconds by dividing by ${hz}, and a zero or negative hz would report every process as having burned an infinite amount of CPU`);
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
