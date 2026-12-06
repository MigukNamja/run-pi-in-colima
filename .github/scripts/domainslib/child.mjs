import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { planForTree, rungLine, droppedKeysLine, wrapCommandString, denyChildEnv } from "../egress-deny.mjs";
import { guardNodeOptions, isNodeTestCommand, NODE_OPTIONS_REPORTER_RE } from "../suite-guard.mjs";
import { streamSink } from "./suitelog.mjs";

let denyMemo = null;
let denyAnnounced = false;

export function suiteDenyPlan(root) {
  if (!denyMemo) denyMemo = planForTree(root);
  if (!denyAnnounced) {
    denyAnnounced = true;
    process.stderr.write(`${rungLine(denyMemo)}\n`);
    const dropped = droppedKeysLine(denyMemo);
    if (dropped) process.stderr.write(`${dropped}\n`);
  }
  return denyMemo;
}

export function childEnv(tap, command) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  env.CI = "true";
  if (tap) {
    const rest = (env.NODE_OPTIONS || "").replace(NODE_OPTIONS_REPORTER_RE, "").trim();
    env.NODE_OPTIONS = rest ? `${rest} --test-reporter=tap` : "--test-reporter=tap";
  }
  if (isNodeTestCommand(command)) env.NODE_OPTIONS = guardNodeOptions(env.NODE_OPTIONS);
  return env;
}

export function exitStatus(code, signal) {
  return signal ? 1 : (code ?? 1);
}

const KILL_GRACE_MS = 2000;
const PROGRESS_CHECK_SECS = 5;

function statCpuTicks(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return { pgrp: Number(fields[2]), ticks: Number(fields[11]) + Number(fields[12]) };
}

function groupCpuTicks(pgid) {
  let entries;
  try {
    entries = readdirSync("/proc");
  } catch {
    return null;
  }
  let total = 0;
  let found = false;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let read;
    try {
      read = statCpuTicks(Number(entry));
    } catch {
      continue;
    }
    if (read.pgrp !== pgid) continue;
    found = true;
    total += read.ticks;
  }
  return found ? total : null;
}

function quietSecs(pid, progress) {
  const now = Date.now();
  const ticks = groupCpuTicks(pid);
  if (ticks !== null && progress.ticks !== null && ticks > progress.ticks) progress.last = now;
  progress.ticks = ticks;
  return (now - progress.last) / 1000;
}

function suiteDeadlineLadder({ state, drainSecs, at, record, finish, killGroup, destroyStreams }) {
  const timers = { deadline: null, kill: null, drain: null, force: null, hung: null, ceiling: null };
  const drainThenFinish = (code, signal) => {
    timers.drain = setTimeout(() => {
      record(
        `# exit without close within ${drainSecs}s — a descendant still holds the domain's stdio; proceeding, the verdict derives from the TAP above`,
      );
      destroyStreams();
      finish(exitStatus(code, signal));
    }, drainSecs * 1000);
  };
  const killAt = (secs, why) => {
    if (state.killed) return;
    state.killed = true;
    state.exceeded = { timeoutSecs: secs };
    record(`# deadline: ${why} at ${at()} — killing the domain's process group (SIGTERM); the TAP above is partial`);
    killGroup("SIGTERM");
    timers.kill = setTimeout(() => {
      record(`# deadline: the group survived SIGTERM for ${KILL_GRACE_MS / 1000}s — SIGKILL`);
      killGroup("SIGKILL");
    }, KILL_GRACE_MS);
    timers.force = setTimeout(() => {
      record(`# close never arrived even after the group kill — a descendant outside the group holds the stdio; proceeding on the TAP above`);
      destroyStreams();
      finish(null);
    }, KILL_GRACE_MS + drainSecs * 1000);
  };
  return { timers, drainThenFinish, killAt };
}

function armProgressTimers({ timers, pid, exited, progress, timeoutSecs, progressWindowSecs, ceilingSecs, record, killAt }) {
  const hung = () => {
    if (exited()) return;
    const quiet = quietSecs(pid, progress);
    if (quiet < progressWindowSecs) return;
    killAt(Math.max(1, Math.round(quiet)), `hung — no output and no CPU time for ${Math.round(quiet)}s`);
  };
  timers.hung = setInterval(hung, Math.min(PROGRESS_CHECK_SECS * 1000, Math.max(250, (progressWindowSecs * 1000) / 4)));
  timers.hung.unref();
  timers.ceiling = setTimeout(() => {
    if (exited()) return;
    killAt(ceilingSecs, `the ${ceilingSecs}s hard ceiling passed, progress or not`);
  }, ceilingSecs * 1000);
  const deferred = () =>
    record(`# deadline: ${timeoutSecs}s reached with progress in the last ${progressWindowSecs}s — deferring the kill to the ${ceilingSecs}s hard ceiling`);
  timers.deadline = setTimeout(() => {
    if (exited()) return;
    if (quietSecs(pid, progress) < progressWindowSecs) {
      deferred();
      return;
    }
    killAt(timeoutSecs, `exceeded ${timeoutSecs}s`);
  }, timeoutSecs * 1000);
}

function wireSuiteChild({ child, sinks, record, at, finish, drainThenFinish }) {
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => sinks.stdout.push(d));
  child.stderr.on("data", (d) => sinks.stderr.push(d));
  child.stdout.on("end", () => {
    sinks.stdout.flush();
    record(`# signal stdout end at ${at()}`);
  });
  child.stderr.on("end", () => {
    sinks.stderr.flush();
    record(`# signal stderr end at ${at()}`);
  });
  child.on("error", (e) => {
    record(`# spawn error: ${e?.message ?? e} at ${at()}`);
    finish(1);
  });
  child.on("exit", (code, signal) => {
    record(`# signal exit: ${signal ? `signal ${signal}` : `code ${code}`} at ${at()}`);
    drainThenFinish(code, signal);
  });
  child.on("close", (code, signal) => {
    record(`# signal close at ${at()}`);
    finish(exitStatus(code, signal));
  });
}

export function superviseSuiteChild({
  root,
  command,
  tap,
  cap,
  heartbeat,
  timeoutSecs,
  drainSecs,
  startedAt,
  progressWindowSecs,
  ceilingSecs,
}) {
  const at = () => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
  const state = { settled: false, exceeded: null, killed: false };
  const record = (line) => {
    if (!state.settled) cap.append(`${line}\n`);
  };
  return new Promise((done) => {
    const plan = suiteDenyPlan(root);
    const env = childEnv(tap, command);
    const composed = wrapCommandString(command, plan, env);
    const child = spawn("bash", ["-c", composed], { cwd: root, env: denyChildEnv(plan, env), detached: true });
    const killGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {}
    };
    const destroyStreams = () => {
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const progress = { last: Date.now(), ticks: null };
    const watch = {
      observe: (bytes) => {
        progress.last = Date.now();
        heartbeat.observe(bytes);
      },
    };
    const sinks = { stdout: streamSink(cap, watch, () => state.settled), stderr: streamSink(cap, watch, () => state.settled) };
    const finish = (status) => {
      if (state.settled) return;
      state.settled = true;
      clearInterval(timers.hung);
      for (const t of Object.values(timers)) clearTimeout(t);
      for (const sink of Object.values(sinks)) sink.flush();
      heartbeat.stop();
      cap.close();
      done({ logPath: cap.logPath, status, exceeded: state.exceeded, elapsedSecs: Math.round((Date.now() - startedAt) / 1000) });
    };
    const { timers, drainThenFinish, killAt } = suiteDeadlineLadder({ state, drainSecs, at, record, finish, killGroup, destroyStreams });
    wireSuiteChild({ child, sinks, record, at, finish, drainThenFinish });
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    armProgressTimers({ timers, pid: child.pid, exited, progress, timeoutSecs, progressWindowSecs, ceilingSecs, record, killAt });
  });
}
