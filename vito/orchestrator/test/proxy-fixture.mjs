import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";
import { startCredProxy } from "../src/proxy.mjs";

export const SANDBOX_REPO_DIR = "/home/agent/workspace";

export function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function fakeDocker() {
  const calls = [];
  let copiedConfig = null;
  const fn = (args) => {
    calls.push(args);
    if (args[0] === "cp") {
      if (args[args.length - 1] === "-") {
        const header = Buffer.alloc(512);
        const name = "usr/local/etc/haproxy/haproxy.cfg";
        header.write(name, 0);
        header.write((0o644).toString(8).padStart(7, "0") + "\0", 100, "ascii");
        header.write(copiedConfig.length.toString(8).padStart(11, "0") + " ", 124, "ascii");
        header.write("ustar", 257, "ascii");
        header.write("00", 263, "ascii");
        const data = Buffer.from(copiedConfig, "utf8");
        const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
        return Buffer.concat([header, data, pad]).toString("latin1");
      }
      copiedConfig = readFileSync(args[1], "utf8");
      return "";
    }
    if (args[0] === "inspect") return "true";
    return "";
  };
  fn.calls = calls;
  return fn;
}

const PI_LINES = [
  `{"type":"session","id":"proxy-test-session","version":"0.1.0"}`,
  `{"type":"agent_start","model":"test/model"}`,
];

export function makeFakeHandle() {
  const calls = [];
  return {
    calls,
    exec: async (command, opts = {}) => {
      calls.push({ command, opts });
      for (const line of PI_LINES) opts.onLine?.(line);
      return { stdout: PI_LINES.join("\n") + "\n", stderr: "", exitCode: 0 };
    },
    close: async () => {
      calls.push({ close: true });
    },
  };
}

export function testCreateSandboxImpl(handle) {
  return (options) =>
    createSandbox({
      ...options,
      _test: { buildSandbox: () => ({ exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }) }), bindMountHandle: handle },
    });
}

export function sink() {
  let text = "";
  return {
    get text() {
      return text;
    },
    write(s) {
      text += s;
    },
  };
}

export const FIXED_NOW = () => new Date("2026-11-08T19:30:00Z");

export function envValuesOf(runArgs) {
  return runArgs.flatMap((a, i) => (runArgs[i - 1] === "-e" ? [a] : []));
}

export function volumeArgsOf(runArgs) {
  return runArgs.flatMap((a, i) => (runArgs[i - 1] === "-v" ? [a] : []));
}

export function cleanup(dirs) {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}

export async function startCapturedProxy(opts) {
  const docker = fakeDocker();
  const handle = await startCredProxy({ ...opts, docker, noSignalHandlers: true });
  return { docker, handle };
}
