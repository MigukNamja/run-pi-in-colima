import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readGateLog, tailOf } from "./afksync-gatelog.mjs";

export function appendFdOf(logPath) {
  assert(typeof logPath === "string" && logPath !== "", `the gate step appends its output to ${JSON.stringify(logPath)}, which is the file the boundary reads back for the refusal`);
  let opened = { fd: null, error: null };
  try {
    opened = { fd: openSync(logPath, "a"), error: null };
  } catch (e) {
    opened = { fd: null, error: `cannot write ${logPath}: ${e?.message ?? e}` };
  }
  assert(opened.error === null || opened.fd === null, `appending to ${JSON.stringify(logPath)} answered fd ${JSON.stringify(opened.fd)} with ${JSON.stringify(opened.error)}; a caller writes to the fd only when no error came back, so exactly one of the two stands`);
  return opened;
}

export function killBounded(child) {
  assert(Number.isInteger(child?.pid), `killBounded kills the process group of ${JSON.stringify(child?.pid)}, the spawned step and everything it started`);
  assert(typeof child?.kill === "function", `killBounded falls back to killing the step ${JSON.stringify(child?.pid)} directly when its group is already gone`);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (e) {
    if (e?.code !== "ESRCH") throw e;
    try {
      child.kill("SIGKILL");
    } catch (inner) {
      if (inner?.code !== "ESRCH") throw inner;
    }
  }
}

export function awaitBoundedExit(child, timeoutSecs) {
  assert(Number.isFinite(timeoutSecs), `the bounded step is killed after ${JSON.stringify(timeoutSecs)} seconds, and a bound that is not a finite number would never fire`);
  assert(typeof child?.on === "function", `the bounded step ${JSON.stringify(child?.pid)} settles on its own exit or error, and it is watched for neither of them otherwise`);
  return new Promise((res) => {
    let settled = false;
    let timedOut = false;
    const finish = (r) => {
      assert(typeof r === "object" && r !== null, `the bounded step settles on ${JSON.stringify(r)}, and the caller reads status, timedOut and error off the record it hands back`);
      assert(typeof r?.status === "number" && typeof r?.timedOut === "boolean", `the settled record for ${JSON.stringify(child?.pid)} carries status ${JSON.stringify(r?.status)} and timedOut ${JSON.stringify(r?.timedOut)}; a settle without both would score as neither a failure nor a timeout`);
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res(r);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killBounded(child);
    }, timeoutSecs * 1000);
    child.on("error", (e) => finish({ status: -1, timedOut, error: String(e?.message ?? e) }));
    child.on("exit", (code, signal) => finish({ status: signal ? -1 : (code ?? -1), timedOut, error: null }));
  });
}

export async function runBounded({ cwd, argv, timeoutSecs, logPath, env = undefined }) {
  assert(Array.isArray(argv) && argv.length > 0, `runBounded spawns ${JSON.stringify(argv?.[0])} under ${JSON.stringify(cwd)}, and an empty argv has no command to run`);
  assert(typeof cwd === "string" || cwd === undefined, `the step runs with ${JSON.stringify(cwd)} as its working directory, which is what a gate's relative paths resolve against`);
  const { fd, error } = appendFdOf(logPath);
  if (error) return { status: -1, timedOut: false, error };
  try {
    const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ["ignore", fd, fd], detached: true, ...(env ? { env } : {}) });
    return await awaitBoundedExit(child, timeoutSecs);
  } finally {
    try {
      closeSync(fd);
    } catch (e) {
      if (e?.code !== "EBADF") throw e;
    }
  }
}

export async function runGateCommand({ cwd, argv, timeoutSecs, logPath, env = undefined }) {
  assert(Array.isArray(argv) && argv.length > 0, `the gate step runs ${JSON.stringify(argv?.join(" "))} in ${JSON.stringify(cwd)}`);
  assert(typeof logPath === "string" && logPath !== "", `the gate's refusal is built from the step's own output at ${JSON.stringify(logPath)}, read back after it exits`);
  const r = await runBounded({ cwd, argv, timeoutSecs, logPath, env });
  return { r, tail: tailOf(logPath), full: readGateLog(logPath) };
}

export function skipLineOf(text, matches) {
  assert(typeof text === "string", `skipLineOf hunts the ${JSON.stringify(text?.split("\n")?.length)} line(s) of captured output for the bound it exceeded`);
  assert(typeof matches === "function", `skipLineOf keeps the first line of the capture that the predicate accepts, and the predicate arrived as ${typeof matches}`);
  return text.split("\n").find(matches) ?? null;
}

export function suiteEnv({ verifyLog, verifyBase = null }) {
  assert(verifyBase === null || typeof verifyBase === "string", `the suite is pinned to ${JSON.stringify(verifyBase)} as the base it diffs, and an unpinned verify compares against whatever HEAD happens to be`);
  assert(verifyLog === undefined || verifyLog === null || typeof verifyLog === "string", `the suite writes its own output to ${JSON.stringify(verifyLog)}, so a strict verify's detail survives the boundary's own step log`);
  const env = { ...process.env, CI: "true" };
  if (verifyBase) env.VERIFY_BASE = verifyBase;
  if (verifyLog) env.VERIFY_LOG = verifyLog;
  return env;
}
