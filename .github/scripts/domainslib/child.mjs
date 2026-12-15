import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { guardNodeOptions, isNodeTestCommand } from "../suite-guard.mjs";
import { withoutRepoLocation } from "../suiteclone.mjs";
import { groupCpuTicks } from "./procsample.mjs";
import { streamSink } from "./suitelog.mjs";

export function childEnv(tap, command, env = process.env) {
  assert(typeof command === "string" && command !== "", `isNodeTestCommand reads ${JSON.stringify(command)} to decide whether the suite guards go into NODE_OPTIONS, and a command that is not text decides for every domain as if it needed no guard`);
  const out = withoutRepoLocation(env);
  delete out.NODE_TEST_CONTEXT;
  delete out.NODE_V8_COVERAGE;
  out.CI = "true";
  const guards = isNodeTestCommand(command);
  if (tap || guards) {
    out.NODE_OPTIONS = guardNodeOptions({ env: out, reporter: tap ? "tap" : null, guards, stripReporters: tap });
  }
  assert(!("NODE_TEST_CONTEXT" in out) && !("NODE_V8_COVERAGE" in out), `the domain inherits ${Object.keys(out).length} variables from the runner, and a NODE_TEST_CONTEXT or NODE_V8_COVERAGE left in them points the child's own run at the parent's context or coverage directory`);
  assert(
    !("GIT_DIR" in out) && !("GIT_WORK_TREE" in out) && !("GIT_INDEX_FILE" in out),
    `the domain child starts with ${Object.keys(out).length} variables and still names a git location: the runner was started by the hook that pushed, and git hands a hook its own repository, so every fixture in the domain would aim its git at the tree running the suite and write there instead of into its own fixture`,
  );
  return out;
}

export function exitStatus(code, signal) {
  assert(code === null || code === undefined || Number.isInteger(code), `the child's exit event carried code ${JSON.stringify(code)} and signal ${JSON.stringify(signal)}, and the status the runner reports is derived from that code`);
  const status = signal ? 1 : (code ?? 1);
  assert(Number.isInteger(status) && status >= 0, `code ${JSON.stringify(code)} under signal ${JSON.stringify(signal)} settles as ${status}, and a status that is not a non-negative integer is reported as the exit code of a domain that had none`);
  return status;
}

const KILL_GRACE_MS = 2000;
const PROGRESS_CHECK_SECS = 5;

function quietSecs(pid, progress) {
  assert(Number.isInteger(pid) && pid > 0, `the quiet check reads /proc/${pid} for the domain's process group, and a pid that is not a positive integer matches no group and reads as no CPU time`);
  assert(Number.isFinite(progress.last), `the window is measured from the last progress stamp ${progress.last}, and a stamp that is not a number makes every check read the domain as infinitely quiet`);
  const now = Date.now();
  const ticks = groupCpuTicks(pid);
  if (ticks !== null && progress.ticks !== null && ticks > progress.ticks) progress.last = now;
  progress.ticks = ticks;
  return (now - progress.last) / 1000;
}

function stampOf(startedAt, now = Date.now()) {
  assert(Number.isFinite(startedAt) && startedAt > 0, `every line the domain writes is stamped with the seconds since ${startedAt}, which runCommand took before it spawned, and the TAP lines the suite pins carry that stamp`);
  const secs = (now - startedAt) / 1000;
  assert(Number.isFinite(secs) && secs >= 0, `the stamp is ${secs}s into the domain, and a stamp that is not a positive number writes a line the TAP parser cannot read`);
  return `${secs.toFixed(1)}s`;
}

function tapLine(cap, state, line) {
  assert(typeof line === "string" && line !== "", `the domain's TAP is line-oriented and this record is ${JSON.stringify(line)}, so nothing an empty line carries reaches the log the verdict reads`);
  assert(!line.includes("\n"), `the record carries a newline, which splits one line of the TAP into two the verdict counts as two`);
  if (!state.settled) cap.append(`${line}\n`);
}

function domainExited(child) {
  assert(child.exitCode === null || Number.isInteger(child.exitCode), `the domain's exit code reads ${JSON.stringify(child.exitCode)}, and the deadline and the hung check both test this before killing the domain`);
  assert(child.signalCode === null || typeof child.signalCode === "string", `the domain's signal reads ${JSON.stringify(child.signalCode)}, and a field that is neither null nor its documented type leaves a domain that has left looking alive forever`);
  return child.exitCode !== null || child.signalCode !== null;
}

function suiteStreams({ cap, heartbeat, state }) {
  assert(typeof cap?.append === "function" && typeof cap?.close === "function", `every chunk the domain writes goes through cap and cap is closed once the domain settles, and a cap without either leaves the TAP the verdict reads incomplete`);
  assert(typeof heartbeat?.observe === "function" && typeof heartbeat?.stop === "function", `the watch marks progress on every chunk and the heartbeat stops when the domain settles, and a heartbeat that cannot do both keeps watching a domain that has finished`);
  const progress = { last: Date.now(), ticks: null };
  const watch = {
    observe: (bytes) => {
      progress.last = Date.now();
      heartbeat.observe(bytes);
    },
  };
  return { progress, sinks: { stdout: streamSink(cap, watch, () => state.settled), stderr: streamSink(cap, watch, () => state.settled) } };
}

function suiteDeadlineLadder({ state, drainSecs, at, record, finish, killGroup, destroyStreams }) {
  assert(Number.isFinite(drainSecs) && drainSecs > 0, `the ladder waits ${drainSecs}s after the exit event for a descendant that still holds the domain's stdio, and a delay that is not positive finishes the domain before that descendant is given up on`);
  assert(typeof finish === "function" && typeof killGroup === "function" && typeof destroyStreams === "function", `finish, killGroup and destroyStreams are handed to timers that fire after this returns, and a call that is not a function throws inside a timer and takes the runner down with it`);
  const timers = { deadline: null, kill: null, drain: null, force: null, hung: null, ceiling: null };
  const drainThenFinish = (code, signal) => {
    const status = exitStatus(code, signal);
    assert(Number.isFinite(drainSecs) && drainSecs > 0, `the drain waits ${drainSecs}s before the verdict is derived from the TAP above, and a timer armed with a delay that is not positive finishes the domain immediately`);
    assert(Number.isInteger(status), `the exit event carried code ${JSON.stringify(code)} and signal ${JSON.stringify(signal)}, which settles as ${status}, and the runner reports that status as the domain's own`);
    timers.drain = setTimeout(() => {
      record(
        `# exit without close within ${drainSecs}s — a descendant still holds the domain's stdio; proceeding, the verdict derives from the TAP above`,
      );
      destroyStreams();
      finish(status);
    }, drainSecs * 1000);
  };
  const killAt = (secs, why) => {
    assert(Number.isFinite(secs) && secs > 0, `the domain is recorded as exceeding ${secs}s, and a deadline that is not a positive number is recorded as NaN in the TAP the verdict reads`);
    assert(typeof why === "string" && why !== "", `the kill is recorded as "${why}", and a blank reason leaves the log with a deadline and no cause for the operator`);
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
      record(`# deadline: close never arrived even after the group kill — a descendant outside the group holds the stdio; proceeding on the TAP above`);
      destroyStreams();
      finish(null);
    }, KILL_GRACE_MS + drainSecs * 1000);
  };
  return { timers, drainThenFinish, killAt };
}

function armProgressTimers({ timers, pid, exited, progress, timeoutSecs, progressWindowSecs, ceilingSecs, record, killAt }) {
  assert([timeoutSecs, progressWindowSecs, ceilingSecs].every((s) => s > 0), `the three windows arm the deadline at ${timeoutSecs}s, the hung check at ${progressWindowSecs}s and the ceiling at ${ceilingSecs}s, and a delay that is not positive reaches setTimeout as NaN, which fires at once and kills a live domain`);
  assert([exited, killAt].every((fn) => typeof fn === "function"), `the timers call exited and killAt long after this returns, and a call that is not a function throws inside a timer and takes the runner down with it`);
  const hung = () => {
    assert(pid > 0, `every progress check reads /proc/${pid}, and a pid that is not a positive integer finds no group and reads as a domain that is not accruing CPU time`);
    if (exited()) return;
    const quiet = quietSecs(pid, progress);
    assert(Number.isFinite(quiet) && quiet >= 0, `the domain has been quiet for ${quiet}s, and a quiet time that is NaN or negative compares false against the window, so a hung domain is never called hung`);
    if (quiet < progressWindowSecs) return;
    killAt(Math.max(1, Math.round(quiet)), `hung — no output and no CPU time for ${Math.round(quiet)}s`);
  };
  timers.hung = setInterval(hung, Math.min(PROGRESS_CHECK_SECS * 1000, Math.max(250, (progressWindowSecs * 1000) / 4)));
  timers.hung.unref();
  timers.ceiling = setTimeout(() => {
    if (exited()) return;
    killAt(ceilingSecs, `the ${ceilingSecs}s hard ceiling passed, progress or not`);
  }, ceilingSecs * 1000);
  const deferred = () => {
    assert(Number.isFinite(timeoutSecs) && timeoutSecs > 0, `the line names the ${timeoutSecs}s deadline being deferred, and a deadline that is not a positive number is written into the TAP as NaN`);
    assert(Number.isFinite(ceilingSecs) && ceilingSecs > 0, `the kill is deferred to the ${ceilingSecs}s hard ceiling, and a ceiling that is not a positive number means a domain past its deadline is never killed at all`);
    record(`# deadline: ${timeoutSecs}s reached with progress in the last ${progressWindowSecs}s — deferring the kill to the ${ceilingSecs}s hard ceiling`);
  };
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
  assert(typeof child.on === "function" && typeof child.stdout?.on === "function" && typeof child.stderr?.on === "function", `the domain's stdio is wired before it writes, and a stream that cannot take a listener leaves the TAP half-written while the runner waits on a close that already happened`);
  assert(typeof sinks?.stdout?.push === "function" && typeof sinks?.stderr?.push === "function", `every chunk is pushed into its sink and flushed when the stream ends, and a sink without push drops the domain's output before the verdict reads the log`);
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
  assert(root?.length > 0, `the domain is spawned with ${JSON.stringify(root)} as its cwd, and a cwd that is not a directory path runs it beside the runner instead of in the tree the manifest resolved`);
  assert(Number.isFinite(startedAt), `every stamp and the reported duration are measured from ${startedAt}, taken by runCommand before it spawned`);
  const at = stampOf.bind(null, startedAt);
  const startedMono = performance.now();
  const state = { settled: false, exceeded: null, killed: false };
  const record = tapLine.bind(null, cap, state);
  return new Promise((done) => {
    const env = childEnv(tap, command);
    const child = spawn("bash", ["-c", command], { cwd: root, env, detached: true });
    const killGroup = (signal) => {
      assert(child.pid > 0, `the signal goes to the group -${child.pid} that the detached child was given, and a pid that is not a positive integer negates to something that is not this domain`);
      assert(signal === "SIGTERM" || signal === "SIGKILL", `the ladder signals ${JSON.stringify(signal)}, and a name process.kill does not know throws inside the catch below and the group survives the kill`);
      try {
        process.kill(-child.pid, signal);
      } catch (e) {
        if (e.code !== "ESRCH") process.stderr.write(`domains: could not signal the group -${child.pid} with ${signal}: ${e.message}\n`);
      }
    };
    const destroyStreams = () => {
      assert(typeof child.stdout?.destroy === "function" && typeof child.stderr?.destroy === "function", `the domain's stdio is closed here so its close can arrive, and a stream that cannot be destroyed leaves the pipe open while the runner waits for an end that never comes`);
      child.stdout.destroy();
      assert(child.stdout.destroyed === true, `the stdout pipe reports destroyed, which is what releases the descriptor a descendant of the domain may still hold`);
      child.stderr.destroy();
      assert(child.stderr.destroyed === true, `the stderr pipe reports destroyed, and a pipe left open keeps the domain from closing at all`);
    };
    const { progress, sinks } = suiteStreams({ cap, heartbeat, state });
    const finish = (status) => {
      if (state.settled) return;
      assert(status === null || Number.isInteger(status), `the domain settles with status ${JSON.stringify(status)}, and the runner reports that value as the exit code of a suite that ran`);
      assert(typeof heartbeat?.stop === "function" && typeof cap?.close === "function", `finish is the last thing a domain gets: it stops the heartbeat and closes the log, and a collaborator that cannot do either leaves the shard watching a domain that has finished and a TAP the verdict reads half-written`);
      state.settled = true;
      clearInterval(timers.hung);
      for (const t of Object.values(timers)) clearTimeout(t);
      for (const sink of Object.values(sinks)) sink.flush();
      heartbeat.stop();
      cap.close();
      done({ logPath: cap.logPath, status, exceeded: state.exceeded, elapsedSecs: Math.round((performance.now() - startedMono) / 1000) });
    };
    const { timers, drainThenFinish, killAt } = suiteDeadlineLadder({ state, drainSecs, at, record, finish, killGroup, destroyStreams });
    wireSuiteChild({ child, sinks, record, at, finish, drainThenFinish });
    const exited = domainExited.bind(null, child);
    armProgressTimers({ timers, pid: child.pid, exited, progress, timeoutSecs, progressWindowSecs, ceilingSecs, record, killAt });
  });
}
