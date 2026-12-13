import assert from "node:assert/strict";
import { spawn } from "node:child_process";

export const spawnJoined = (cmd, args = [], opts = {}) => {
  assert(typeof cmd === "string" && cmd !== "", `spawnJoined execs ${JSON.stringify(cmd)} and is the awaited spawn the orphan rule points callers at; spawn raises ERR_INVALID_ARG_VALUE on an empty program before a child exists, so the caller gets a rejection carrying no status and no output to report`);
  assert(Array.isArray(args), `spawnJoined hands ${JSON.stringify(args)} to spawn as argv; node raises ERR_INVALID_ARG_TYPE on a string argv, and a shell-style argument list would arrive as one program name rather than a command and its arguments`);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, detached: undefined });
    const kill = () => {
      assert(Number.isInteger(child.pid) && child.pid > 0, `the parent's exit handler SIGKILLs pid ${child.pid} because this child's close never arrived; a child with no pid was never forked, there is nothing to signal, and the caller's promise stays unsettled with its output unread`);
      const sent = child.kill("SIGKILL");
      assert(sent === true || child.exitCode !== null || child.signalCode !== null, `the parent is exiting and its SIGKILL of pid ${child.pid} came back ${sent}, with exit ${child.exitCode} and signal ${child.signalCode}; a child that took neither the signal nor an exit is still running once its parent is gone, which is the orphan this seam exists to prevent`);
    };
    process.once("exit", kill);
    const out = [];
    const err = [];
    child.stdout?.on("data", (d) => out.push(d));
    child.stderr?.on("data", (d) => err.push(d));
    child.on("error", (e) => {
      process.off("exit", kill);
      reject(e);
    });
    child.on("close", (code, signal) => {
      process.off("exit", kill);
      resolve({ code, signal, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
    });
  });
};
