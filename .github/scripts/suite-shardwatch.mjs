import assert from "node:assert/strict";
import { CLOCK_TICKS_PER_SEC, readProcs, testFilesIn, treeCpuTicks, treeMembers } from "./domainslib/procsample.mjs";
import { DEFAULT_CEILING_MS, DEFAULT_PROGRESS_WINDOW_MS } from "./suite-timing.mjs";

export { DEFAULT_CEILING_MS, DEFAULT_PROGRESS_WINDOW_MS };

const positiveMs = (raw, fallback) => {
  assert(Number.isFinite(fallback) && fallback > 0, `positiveMs falls back to ${fallback} when ${JSON.stringify(raw)} is not a positive whole number; the fallback is the limit the suite runs under by default, and one that is not a positive number arms a timer that fires before the first test starts`);
  const n = Number(raw);
  const out = Number.isInteger(n) && n > 0 ? n : fallback;
  assert(Number.isInteger(out) && out > 0, `${JSON.stringify(raw)} resolved to ${out}; watchShards takes that value as a timer delay and a shard's silence threshold, and a value that is not a positive whole number kills both shards whatever they print`);
  return out;
};

export const shardWatchLimits = (env = process.env) => {
  const windowMs = positiveMs(env.SUITE_PROGRESS_WINDOW_MS, DEFAULT_PROGRESS_WINDOW_MS);
  const ceilingMs = positiveMs(env.SUITE_WATCHDOG_MS, DEFAULT_CEILING_MS);
  assert(windowMs > 0, `SUITE_PROGRESS_WINDOW_MS resolved to ${windowMs}; watchShards calls a shard silent once it has written no TAP for that long, and a non-positive window flags every shard on the first poll and kills a suite that is still starting`);
  assert(ceilingMs > 0, `SUITE_WATCHDOG_MS resolved to ${ceilingMs}; it is the setTimeout that kills both shards progress or not, and a non-positive ceiling ends the run before it can report anything`);
  return { windowMs, ceilingMs };
};

const describe = (s) => {
  assert(typeof s?.name === "string" && s.name !== "", `describe blames ${JSON.stringify(s?.name)} for the kill; the line is the only record of which of the two shards went quiet, and an unnamed shard leaves the operator no process group to look at`);
  assert(Number.isFinite(s?.cpuTicks) && s.cpuTicks >= 0, `describe reads ${JSON.stringify(s?.cpuTicks)} CPU ticks for ${s?.name}; the silence rule is "used no CPU", and a tick count that is not a finite count prints NaNs — a shard that burned CPU reported as one that did nothing`);
  return `${s.name}: last test started ${s.lastFile ?? "none seen"}, CPU seen ${(s.cpuTicks / CLOCK_TICKS_PER_SEC).toFixed(1)}s`;
};

export function killLine(rule, { elapsedMs, windowMs, ceilingMs, shards, quiet }) {
  assert(rule === "silence" || rule === "ceiling", `killLine was asked for the ${JSON.stringify(rule)} rule; every other value takes the ceiling branch, and the operator is then told the wall-clock ceiling passed when the shard actually went quiet`);
  assert(Array.isArray(shards) && shards.length > 0, `killLine describes ${shards?.length} shards; each one is named with the last test it started, and a line with none names no shard at all`);
  assert(Number.isFinite(elapsedMs) && Number.isFinite(windowMs) && Number.isFinite(ceilingMs), `killLine was handed ${JSON.stringify(elapsedMs)}ms elapsed against a ${JSON.stringify(windowMs)}ms window and a ${JSON.stringify(ceilingMs)}ms ceiling; every figure it prints is a Date.now() delta from the caller's clock, and one that is not a number prints "NaNs elapsed" for a run that hung nowhere`);
  const why =
    rule === "silence"
      ? `silence: ${quiet.name} wrote no TAP and used no CPU across its process tree for ${Math.round(quiet.quietMs / 100) / 10}s (window ${Math.round(windowMs / 100) / 10}s, SUITE_PROGRESS_WINDOW_MS); hung`
      : `ceiling: the ${Math.round(ceilingMs / 100) / 10}s wall-clock ceiling passed, progress or not (SUITE_WATCHDOG_MS)`;
  return `test-parallel: WATCHDOG — ${Math.round(elapsedMs / 100) / 10}s elapsed, killing both shards (${why}; ${shards.map(describe).join("; ")}; a loud failure, not a skip)`;
}

function sample(s, now, procs) {
  assert(procs === null || Array.isArray(procs), `sample was handed ${procs === null ? "no process listing" : typeof procs}; readProcs returns null when /proc cannot be read and the shard is then left unsampled, and anything else is walked as if it were a list of processes`);
  const ticks = treeCpuTicks(s.child.pid, procs);
  if (ticks === null) return false;
  assert(Number.isInteger(ticks) && ticks >= 0, `${s.child.pid}'s process tree reads as ${ticks} CPU ticks; the watchdog adds that onto the shard's total and prints it as "CPU seen", and a count that is not a whole number makes every later comparison false, so the shard is killed as silent while burning CPU`);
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

export function watchShards({ shards, limits, onKill, now = Date.now, readTable = readProcs }) {
  assert(Array.isArray(shards) && shards.every((s) => s.child), `watchShards was handed ${shards?.length} shards; it samples each one's child pid against /proc, and a shard without a child is one the watchdog can neither watch nor blame`);
  assert(limits?.windowMs > 0 && limits?.ceilingMs > 0, `watchShards polls at a quarter of a ${limits?.windowMs}ms window and arms the ceiling at ${limits?.ceilingMs}ms; a window or ceiling that is not a positive number arms a timer that fires immediately and kills both shards before the suite reports`);
  assert(typeof onKill === "function", `watchShards hands its kill reason to onKill; that line is the only thing that says why both shards were killed, and a missing handler ends the run with the shards gone and no reason recorded`);
  assert(typeof readTable === "function", `watchShards was handed ${typeof readTable} as its process-table reader; every poll calls it once and hands the answer to each shard's tree walk, and a reader that is not a function throws inside the poll interval — past which the shard stops being sampled and a shard still working reads as silent`);
  const startedAt = now();
  const state = shards.map((s) => ({ ...s, ticks: null, cpuTicks: 0, lastProgress: startedAt, lastFile: null, seenFiles: new Set(), sampled: false }));
  const alive = () => {
    const running = state.filter((s) => s.child.exitCode === null && s.child.signalCode === null);
    assert(running.every((s) => Number.isInteger(s.child.pid)), `alive() passed ${running.length} shard(s) on to the sampler, which reads /proc/<pid>/stat for each; a shard without a pid reads as a tree that used no CPU, and a live shard is then killed as silent`);
    assert(running.every((s) => Number.isFinite(s.lastProgress)), `alive() measured ${running.length} shard(s) against a last-progress stamp of ${running.map((s) => JSON.stringify(s.lastProgress)).join(", ")}; the silence test is now minus that stamp, and a stamp that is not a number is never past the window, so a hung shard is caught only by the ceiling`);
    return running;
  };
  const fire = (rule, quiet) => {
    assert(rule === "ceiling" || typeof quiet?.name === "string", `fire ran the ${JSON.stringify(rule)} rule for ${JSON.stringify(quiet?.name)}; the silence line names the shard that wrote no TAP and the operator kills that shard's process group, and an unnamed shard leaves the kill unattributed`);
    const elapsedMs = now() - startedAt;
    const line = killLine(rule, { elapsedMs, ...limits, shards: state, quiet });
    assert(line.includes(`${rule}:`), `fire hands onKill the ${JSON.stringify(rule)} tag and the line "${line.slice(0, 60)}…"; the operator acts on the rule the line names and the recorder tags the rule fire was called with, so a line that names the other rule sends one kill to two different causes`);
    stop();
    onKill(rule, line);
  };
  const timer = setInterval(() => {
    const t = now();
    const procs = readTable();
    for (const s of alive()) s.sampled = sample(s, t, procs) || s.sampled;
    const hung = alive().find((s) => s.sampled && t - s.lastProgress >= limits.windowMs);
    if (hung) fire("silence", { name: hung.name, quietMs: t - hung.lastProgress });
  }, Math.min(5000, Math.max(250, limits.windowMs / 4)));
  const ceiling = setTimeout(() => fire("ceiling"), limits.ceilingMs);
  const stop = () => {
    assert(typeof timer?.unref === "function", `stop clears ${String(timer)} with clearInterval; a handle that is not a Node Timeout clears nothing and says nothing, so the poll interval outlives the verdict and keeps holding the event loop open`);
    assert(typeof ceiling?.unref === "function", `stop clears ${String(ceiling)} with clearTimeout; a ceiling timer that outlives stop fires after the run reported and prints a second WATCHDOG line for shards that are already gone`);
    clearInterval(timer);
    clearTimeout(ceiling);
  };
  return {
    stop,
    touch: (name) => {
      const s = state.find((x) => x.name === name);
      if (s) s.lastProgress = now();
    },
  };
}
