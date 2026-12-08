import { CLOCK_TICKS_PER_SEC, readProcs, testFilesIn, treeCpuTicks, treeMembers } from "./domainslib/procsample.mjs";

export const DEFAULT_PROGRESS_WINDOW_MS = 300000;
export const DEFAULT_CEILING_MS = 3600000;

const positiveMs = (raw, fallback) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const shardWatchLimits = (env = process.env) => ({
  windowMs: positiveMs(env.SUITE_PROGRESS_WINDOW_MS, DEFAULT_PROGRESS_WINDOW_MS),
  ceilingMs: positiveMs(env.SUITE_WATCHDOG_MS, DEFAULT_CEILING_MS),
});

const secs = (ms) => Math.round(ms / 100) / 10;

const describe = (s) => `${s.name}: last test started ${s.lastFile ?? "none seen"}, CPU seen ${(s.cpuTicks / CLOCK_TICKS_PER_SEC).toFixed(1)}s`;

export function killLine(rule, { elapsedMs, windowMs, ceilingMs, shards, quiet }) {
  const why =
    rule === "silence"
      ? `silence: ${quiet.name} wrote no TAP and used no CPU across its process tree for ${secs(quiet.quietMs)}s (window ${secs(windowMs)}s, SUITE_PROGRESS_WINDOW_MS); hung`
      : `ceiling: the ${secs(ceilingMs)}s wall-clock ceiling passed, progress or not (SUITE_WATCHDOG_MS)`;
  return `test-parallel: WATCHDOG — ${secs(elapsedMs)}s elapsed, killing both shards (${why}; ${shards.map(describe).join("; ")}; a loud failure, not a skip)`;
}

function sample(s, now, procs) {
  const ticks = treeCpuTicks(s.child.pid, procs);
  if (ticks === null) return false;
  const files = testFilesIn(treeMembers(s.child.pid, procs));
  const fresh = files.filter((f) => !s.seenFiles.has(f));
  fresh.forEach((f) => s.seenFiles.add(f));
  if (fresh.length) s.lastFile = fresh[fresh.length - 1];
  else if (files.length && !files.includes(s.lastFile)) s.lastFile = files[files.length - 1];
  if (s.ticks !== null && ticks > s.ticks) {
    s.cpuTicks += ticks - s.ticks;
    s.lastProgress = now;
  }
  s.ticks = ticks;
  return true;
}

export function watchShards({ shards, limits, onKill, now = Date.now }) {
  const startedAt = now();
  const state = shards.map((s) => ({ ...s, ticks: null, cpuTicks: 0, lastProgress: startedAt, lastFile: null, seenFiles: new Set(), sampled: false }));
  const live = () => state.filter((s) => s.child.exitCode === null && s.child.signalCode === null);
  const fire = (rule, quiet) => {
    stop();
    onKill(rule, killLine(rule, { elapsedMs: now() - startedAt, ...limits, shards: state, quiet }));
  };
  const timer = setInterval(() => {
    const t = now();
    const procs = readProcs();
    for (const s of live()) s.sampled = sample(s, t, procs) || s.sampled;
    const hung = live().find((s) => s.sampled && t - s.lastProgress >= limits.windowMs);
    if (hung) fire("silence", { name: hung.name, quietMs: t - hung.lastProgress });
  }, Math.min(5000, Math.max(250, limits.windowMs / 4)));
  const ceiling = setTimeout(() => fire("ceiling"), limits.ceilingMs);
  const stop = () => {
    clearInterval(timer);
    clearTimeout(ceiling);
  };
  timer.unref();
  ceiling.unref();
  return {
    stop,
    touch: (name) => {
      const s = state.find((x) => x.name === name);
      if (s) s.lastProgress = now();
    },
  };
}
