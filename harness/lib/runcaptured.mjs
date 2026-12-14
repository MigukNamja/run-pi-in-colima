import assert from "node:assert/strict";
import { execFile } from "node:child_process";

export function runCaptured(cmd, args, opts = {}) {
  assert(typeof cmd === "string" && cmd.length > 0, `runCaptured runs one named program, so cmd must be a non-empty string; got ${JSON.stringify(cmd)}`);
  assert(Array.isArray(args), `runCaptured passes execFile its arguments as one array; got ${JSON.stringify(args)}`);
  return new Promise((resolve) => {
    execFile(cmd, args, { ...opts, encoding: "utf8" }, (error, stdout, stderr) => {
      resolve({
        status: error === null ? 0 : typeof error.code === "number" ? error.code : null,
        signal: error?.signal ?? null,
        stdout: stdout ?? "",
        stderr: stderr ?? "",
      });
    });
  });
}
