import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_HZ, DEFAULT_LOOKBACK_MS, DEFAULT_SAMPLE_MS, MAX_ERRORS, MAX_FILES, bounded, statSafe, tailFile } from "./watchdogproc.mjs";
import { agentPids, recentFilesInTree, readProcesses, treeOf } from "./watchdogtree.mjs";

export { activityBetween } from "./watchdogtree.mjs";
export { parseStat } from "./watchdogproc.mjs";

const NUMBER_FLAGS = new Set(["--sample-ms", "--lookback-ms", "--hz"]);
const FLAG_KEYS = { "--proc-root": "procRoot", "--worktree": "worktree", "--sample-ms": "sampleMs", "--lookback-ms": "lookbackMs", "--hz": "hz" };
const KEBAB_FLAG_NAMES = new Map([["sampleMs", "--sample-ms"], ["lookbackMs", "--lookback-ms"], ["hz", "--hz"]]);

function sleep(ms) {
  assert(Number.isSafeInteger(ms) && ms >= 0, `sleep waits ${ms}ms between the two reads of the process table, and a timer that is not a whole number of milliseconds leaves the sampler with a delta of nothing`);
  assert(ms <= 2_147_483_647, `sleep waits ${ms}ms between the two reads of the process table, and the timer's delay is a 32-bit count, so a longer wait would fire at once and read the process table twice in the same instant`);
  return new Promise((done) => setTimeout(done, ms));
}

function roleOf(p, agents, roots) {
  assert(Array.isArray(agents), `roleOf reads the pid ${JSON.stringify(p?.pid)} out of the agent list ${JSON.stringify(agents)}, which is what separates the session from everything else on the host`);
  assert(Array.isArray(roots), `roleOf falls back to the roots ${JSON.stringify(roots)} when no agent was matched, and a list that is not a list would match nothing and call every process a descendant`);
  if (agents.includes(p.pid)) return "agent";
  if (agents.length > 0) return "descendant";
  return roots.includes(p.pid) ? "container" : "descendant";
}

function processRow({ p, prev, agents, roots, hz }) {
  assert(Number.isFinite(hz) && hz > 0, `processRow turns ${JSON.stringify(p?.cpuTicks)} ticks into milliseconds by dividing by the clock rate ${JSON.stringify(hz)}, and a rate that is not positive would report a busy process as idle or as impossible`);
  assert(p === null || p === undefined || p.fdFiles === undefined || Array.isArray(p.fdFiles), `processRow carries ${JSON.stringify(p?.fdFiles)} through as the files the process held open, and fdRecords spreads every row's list into one set`);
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
  assert(typeof path === "string" && path.length > 0, `fdRecord stats the descriptor ${JSON.stringify(path)} that the process held open, and an empty path would stat the sampler's own working directory and record it as an open file`);
  assert(Number.isFinite(nowMs) && lookbackMs >= 0, `fdRecord keeps a descriptor only while its age is inside ${JSON.stringify(lookbackMs)}ms of the sample taken at ${JSON.stringify(nowMs)}, and a clock that is not a number would keep every descriptor it was given`);
  const s = statSafe(path);
  if (!s || nowMs - s.mtimeMs > lookbackMs) return null;
  return { path, size: s.size, mtimeMs: Math.round(s.mtimeMs), tail: tailFile(path) };
}

function fdRecords(processRows, nowMs, lookbackMs) {
  assert(Array.isArray(processRows), `fdRecords collects the open files of the ${JSON.stringify(processRows)} process rows it was given, and it flatMaps over them, so a list that is not a list would throw before one descriptor is read`);
  assert(processRows.every((p) => p.fdFiles === undefined || Array.isArray(p.fdFiles)), `fdRecords spreads every row's open-file list, ${JSON.stringify(processRows.map((p) => p.fdFiles))}, into one set`);
  const unique = [...new Set(processRows.flatMap((p) => p.fdFiles))];
  return unique.map((path) => fdRecord(path, nowMs, lookbackMs)).filter(Boolean).slice(0, MAX_FILES);
}

function newestRecords(worktree, nowMs, lookbackMs) {
  assert(typeof worktree === "string" && worktree.length > 0, `newestRecords walks ${JSON.stringify(worktree)} for the files the session touched, and an empty worktree would resolve to the sampler's own directory and report its files as the tree's`);
  assert(Number.isFinite(nowMs), `newestRecords asks the tree walk what changed within ${JSON.stringify(lookbackMs)}ms of ${JSON.stringify(nowMs)}, and a clock that is not a number would keep every file it walked`);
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
  assert(typeof worktree === "string" && worktree.length > 0, `sampleTree reports the tree under ${JSON.stringify(worktree)}, which it resolves for the record it prints, and an empty worktree would name the sampler's own directory as the session's`);
  assert(lookbackMs >= 0, `sampleTree walks back ${JSON.stringify(lookbackMs)}ms for the files the session touched, and a lookback of less than nothing would keep none of them`);
  const errors = [];
  const first = readProcesses({ procRoot, hz, errors });
  await sleep(sampleMs);
  const second = readProcesses({ procRoot, hz, errors });
  const agents = agentPids(second.processes);
  const roots = agents.length > 0 ? agents : [1];
  const tree = treeOf(second.processes, roots);
  const beforeByPid = new Map(first.processes.map((p) => [p.pid, p]));
  const nowMs = now();
  const processRows = second.processes.filter((p) => tree.has(p.pid)).map((p) => processRow({ p, prev: beforeByPid.get(p.pid), agents, roots, hz }));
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
  assert(Array.isArray(argv), `parseArgs reads ${JSON.stringify(argv)} as the sampler's command line, and it walks the words looking for flags it knows`);
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    const key = FLAG_KEYS[arg];
    if (!key) throw new Error(`unknown flag: ${arg}`);
    const raw = argv[++i];
    assert(raw !== undefined, `parseArgs read the flag ${arg} with no value after it, and an absent value is not a default: --worktree would drop out and the sampler would walk its own working directory`);
    opts[key] = NUMBER_FLAGS.has(arg) ? Number.parseInt(raw, 10) : raw;
  }
  for (const key of ["sampleMs", "lookbackMs", "hz"]) {
    const value = opts[key];
    if (value !== undefined && !Number.isFinite(value)) throw new Error(`${KEBAB_FLAG_NAMES.get(key)} needs a number`);
  }
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  assert(Array.isArray(argv), `main parses ${JSON.stringify(argv)} as the sampler's command line, and it walks the words looking for the flags it knows, so a non-list would throw before the usage line is ever written`);
  let opts;
  assert(Array.isArray(argv) && argv.every((word) => typeof word === "string"), `main parses the ${JSON.stringify(argv)} words of the sampler's command line, and parseArgs looks each one up in FLAG_KEYS, so a word that is not text would match no flag and exit 2 on a command line that was given`);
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
