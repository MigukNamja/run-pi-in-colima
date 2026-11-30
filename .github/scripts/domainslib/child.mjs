import { spawn } from "node:child_process";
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

function suiteDeadlineLadder({ state, timeoutSecs, drainSecs, at, record, finish, killGroup, destroyStreams }) {
  const timers = { deadline: null, kill: null, drain: null, force: null };
  const drainThenFinish = (code, signal) => {
    timers.drain = setTimeout(() => {
      record(
        `# exit without close within ${drainSecs}s — a descendant still holds the domain's stdio; proceeding, the verdict derives from the TAP above`,
      );
      destroyStreams();
      finish(exitStatus(code, signal));
    }, drainSecs * 1000);
  };
  const killAtDeadline = () => {
    state.exceeded = { timeoutSecs };
    record(`# deadline: exceeded ${timeoutSecs}s at ${at()} — killing the domain's process group (SIGTERM); the TAP above is partial`);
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
  return { timers, drainThenFinish, killAtDeadline };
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

export function superviseSuiteChild({ root, command, tap, cap, heartbeat, timeoutSecs, drainSecs, startedAt }) {
  const at = () => `${((Date.now() - startedAt) / 1000).toFixed(1)}s`;
  const state = { settled: false, exceeded: null };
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
    const sinks = { stdout: streamSink(cap, heartbeat, () => state.settled), stderr: streamSink(cap, heartbeat, () => state.settled) };
    const finish = (status) => {
      if (state.settled) return;
      state.settled = true;
      for (const t of Object.values(timers)) clearTimeout(t);
      for (const sink of Object.values(sinks)) sink.flush();
      heartbeat.stop();
      cap.close();
      done({ logPath: cap.logPath, status, exceeded: state.exceeded, elapsedSecs: Math.round((Date.now() - startedAt) / 1000) });
    };
    const { timers, drainThenFinish, killAtDeadline } = suiteDeadlineLadder({ state, timeoutSecs, drainSecs, at, record, finish, killGroup, destroyStreams });
    wireSuiteChild({ child, sinks, record, at, finish, drainThenFinish });
    timers.deadline = setTimeout(killAtDeadline, timeoutSecs * 1000);
  });
}
