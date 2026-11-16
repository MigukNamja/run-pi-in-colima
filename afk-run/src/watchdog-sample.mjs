import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_HZ, DEFAULT_LOOKBACK_MS, DEFAULT_SAMPLE_MS, MAX_ERRORS, MAX_FILES, bounded, statSafe, tailFile } from "./watchdogproc.mjs";
import { agentPids, recentFilesInTree, readProcesses, treeOf } from "./watchdogtree.mjs";

export { activityBetween } from "./watchdogtree.mjs";
export { parseStat } from "./watchdogproc.mjs";

const NUMBER_FLAGS = new Set(["--sample-ms", "--lookback-ms", "--hz"]);
const FLAG_KEYS = { "--proc-root": "procRoot", "--worktree": "worktree", "--sample-ms": "sampleMs", "--lookback-ms": "lookbackMs", "--hz": "hz" };

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function roleOf(p, agents, roots) {
  if (agents.includes(p.pid)) return "agent";
  if (agents.length > 0) return "descendant";
  return roots.includes(p.pid) ? "container" : "descendant";
}

function processRow(p, prev, agents, roots, hz) {
  return {
    pid: p.pid,
    ppid: p.ppid,
    state: p.state,
    cmd: p.cmd,
    role: roleOf(p, agents, roots),
    elapsedSecs: Math.round(p.elapsedSecs),
    cpuMsDelta: prev ? Math.round(((p.cpuTicks - prev.cpuTicks) * 1000) / hz) : null,
    writeBytesDelta: prev ? Math.max(0, p.ioWriteBytes - prev.ioWriteBytes) : null,
    fdFiles: p.fdFiles,
  };
}

function fdRecord(path, nowMs, lookbackMs) {
  const s = statSafe(path);
  if (!s || nowMs - s.mtimeMs > lookbackMs) return null;
  return { path, size: s.size, mtimeMs: Math.round(s.mtimeMs), tail: tailFile(path) };
}

function fdRecords(processRows, nowMs, lookbackMs) {
  const unique = [...new Set(processRows.flatMap((p) => p.fdFiles))];
  return unique.map((path) => fdRecord(path, nowMs, lookbackMs)).filter(Boolean).slice(0, MAX_FILES);
}

function newestRecords(worktree, nowMs, lookbackMs) {
  if (!existsSync(worktree)) return [];
  return recentFilesInTree(worktree, lookbackMs, nowMs).map((f) => ({ ...f, tail: tailFile(f.path) }));
}

export async function sampleTree({
  procRoot = "/proc",
  worktree = process.cwd(),
  sampleMs = DEFAULT_SAMPLE_MS,
  lookbackMs = DEFAULT_LOOKBACK_MS,
  hz = DEFAULT_HZ,
  now = () => Date.now(),
} = {}) {
  const errors = [];
  const first = readProcesses({ procRoot, hz, errors });
  await sleep(sampleMs);
  const second = readProcesses({ procRoot, hz, errors });
  const agents = agentPids(second.processes);
  const roots = agents.length > 0 ? agents : [1];
  const tree = treeOf(second.processes, roots);
  const beforeByPid = new Map(first.processes.map((p) => [p.pid, p]));
  const nowMs = now();
  const processRows = second.processes.filter((p) => tree.has(p.pid)).map((p) => processRow(p, beforeByPid.get(p.pid), agents, roots, hz));
  const active = processRows.some((p) => (p.cpuMsDelta ?? 0) > 0 || (p.writeBytesDelta ?? 0) > 0);
  return {
    ok: true,
    sampledAtMs: nowMs,
    uptimeSecs: Math.round(second.uptime),
    sampleMs,
    hz,
    worktree: resolve(worktree),
    agentFound: agents.length > 0,
    agentPids: roots,
    active,
    processes: processRows,
    fdFiles: fdRecords(processRows, nowMs, lookbackMs),
    newestFiles: newestRecords(worktree, nowMs, lookbackMs),
    errors: errors.slice(0, MAX_ERRORS),
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    const key = FLAG_KEYS[arg];
    if (!key) throw new Error(`unknown flag: ${arg}`);
    const raw = argv[++i];
    opts[key] = NUMBER_FLAGS.has(arg) ? Number.parseInt(raw, 10) : raw;
  }
  for (const key of ["sampleMs", "lookbackMs", "hz"]) if (opts[key] !== undefined && !Number.isFinite(opts[key])) throw new Error(`--${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)} needs a number`);
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e?.message ?? e}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write("usage: node watchdog-sample.mjs [--proc-root DIR] [--worktree DIR] [--sample-ms N] [--lookback-ms N] [--hz N]\n");
    return 0;
  }
  try {
    process.stdout.write(`${JSON.stringify(await sampleTree(opts))}\n`);
    return 0;
  } catch (e) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: bounded(e?.message ?? e, 500) })}\n`);
    return 0;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const code = await main();
  process.exitCode = code;
}
