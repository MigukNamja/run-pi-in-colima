import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSandbox } from "@ai-hero/sandcastle";

export const PI_LINES = [
  `{"type":"session","id":"test-session","version":"0.1.0"}`,
  `{"type":"agent_start","model":"test/model"}`,
];

export const FIXED_NOW = () => new Date("2026-11-08T18:15:30Z");

export function initTempRepo() {
  const repo = mkdtempSync(join(tmpdir(), "vito-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", repo, "config", "user.name", "test"]);
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  execFileSync("git", ["-C", repo, "add", "seed.txt"]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
  return repo;
}

export function makeFakeHandle({ piLines = PI_LINES, exitCode = 0, writeSession = true, onExec } = {}) {
  const calls = [];
  return {
    calls,
    exec: async (command, opts = {}) => {
      calls.push({ command, opts });
      if (onExec) onExec(command, opts);
      if (writeSession) {
        const dir = join(opts.cwd, ".sandcastle", "pi-sessions");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "20260101-000000_test-session.jsonl"), piLines.join("\n") + "\n");
      }
      for (const line of piLines) opts.onLine?.(line);
      return { stdout: piLines.join("\n") + "\n", stderr: "pi stderr noise\n", exitCode };
    },
    close: async () => {
      calls.push({ close: true });
    },
  };
}

export function fakeProviderFactory(handle, stops) {
  return async (input) => {
    return {
      provider: {
        tag: "bind-mount",
        name: "fake",
        env: {},
        create: async () => handle,
      },
      containerName: `vito-${input.runId}`,
      labels: input,
      stop: async () => stops.push(input.runId),
    };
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
    set text(value) {
      text = value;
    },
    write(s) {
      text += s;
    },
  };
}
