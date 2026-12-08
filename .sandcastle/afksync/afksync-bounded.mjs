import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readGateLog, tailOf } from "./afksync-gatelog.mjs";

export function appendFdOf(logPath) {
  try {
    return { fd: openSync(logPath, "a"), error: null };
  } catch (e) {
    return { fd: null, error: `cannot write ${logPath}: ${e?.message ?? e}` };
  }
}

export function killBounded(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

export function awaitBoundedExit(child, timeoutSecs) {
  return new Promise((res) => {
    let settled = false;
    let timedOut = false;
    const finish = (r) => {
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

export async function runBounded(cwd, argv, timeoutSecs, logPath, env = undefined) {
  const { fd, error } = appendFdOf(logPath);
  if (error) return { status: -1, timedOut: false, error };
  try {
    const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ["ignore", fd, fd], detached: true, ...(env ? { env } : {}) });
    return await awaitBoundedExit(child, timeoutSecs);
  } finally {
    try {
      closeSync(fd);
    } catch {}
  }
}

export async function runGateCommand({ cwd, argv, timeoutSecs, logPath, env = undefined }) {
  const r = await runBounded(cwd, argv, timeoutSecs, logPath, env);
  return { r, tail: tailOf(logPath), full: readGateLog(logPath) };
}

export function skipLineOf(text, matches) {
  return text.split("\n").find(matches) ?? null;
}

export function suiteEnv({ verifyLog, verifyBase = null }) {
  const env = { ...process.env, CI: "true" };
  if (verifyBase) env.VERIFY_BASE = verifyBase;
  if (verifyLog) env.VERIFY_LOG = verifyLog;
  return env;
}
