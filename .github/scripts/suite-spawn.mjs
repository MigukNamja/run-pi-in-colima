import { spawn } from "node:child_process";

export const spawnJoined = (cmd, args = [], opts = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, detached: undefined });
    const kill = () => child.kill("SIGKILL");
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
