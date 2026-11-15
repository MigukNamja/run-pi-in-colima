import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const PI_LINES = [
  `{"type":"session","id":"cancel-session"}`,
  `{"type":"agent_start","model":"test/model"}`,
  `{"type":"message_update","text":"partial"}`,
];

export function initTempRepo() {
  const repo = mkdtempSync(join(tmpdir(), "vito-cancel-repo-"));
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
  execFileSync("git", ["-C", repo, "config", "user.name", "test"]);
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  execFileSync("git", ["-C", repo, "add", "seed.txt"]);
  execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
  return repo;
}

export function sink() {
  let text = "";
  return { write: (s) => (text += s), get text() { return text; } };
}

export function deferred() {
  let resolveIt;
  const promise = new Promise((resolve) => { resolveIt = resolve; });
  return { promise, resolve: resolveIt };
}

export function waitingHandle({ gate } = {}) {
  const calls = { exec: 0, stop: 0 };
  const handle = {
    calls,
    exec: async (command, opts = {}) => {
      calls.exec += 1;
      const dir = join(opts.cwd, ".sandcastle", "pi-sessions");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "20260101-000000_cancel-session.jsonl"), PI_LINES.join("\n") + "\n");
      for (const line of PI_LINES) opts.onLine?.(line);
      if (gate) await gate.promise;
      return { stdout: "done\n", stderr: "", exitCode: 0 };
    },
    close: async () => {},
  };
  const factory = async (input) => ({
    provider: { tag: "bind-mount", name: "fake", env: {}, create: async () => handle },
    containerName: `vito-${input.runId}`,
    labels: input,
    stop: async () => { calls.stop += 1; },
  });
  return { handle, factory, calls };
}

export function testCreateSandboxImpl(handle) {
  return (options) =>
    createSandboxForTest(options, handle);
}

export function createSandboxForTest(options, handle) {
  return {
    worktreePath: options.cwd,
    branch: options.branch,
    exec: (command, opts) => handle.exec(command, { ...opts, cwd: options.cwd }),
    close: handle.close,
  };
}

export async function waitFor(predicate, what) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error(`timed out waiting for ${what}`);
}

export const CHILD_SCRIPT = `
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeAbort, runSpawn } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "spawn-one.mjs")).href)};

const [repo, runsDir, runId] = process.argv.slice(2);
const abort = makeAbort();
const providerFactory = async (input) => ({
  provider: { tag: "bind-mount", name: "fake", env: {}, create: async () => ({}) },
  containerName: "vito-" + input.runId,
  labels: input,
  stop: async () => {},
});
const createSandboxImpl = () => {
  process.on("SIGTERM", () => {
    console.log("vendored shutdown handler ran");
    process.exit(1);
  });
  return { worktreePath: repo, branch: "vito/" + runId, exec: () => new Promise(() => {}), close: async () => {} };
};
const status = () => {
  try {
    return JSON.parse(readFileSync(join(runsDir, runId, "record.json"), "utf8")).status;
  } catch {
    return null;
  }
};
const run = runSpawn({ task: "child task", runsDir, repoRoot: repo, providerFactory, createSandboxImpl, runId, abort });
const keepAlive = setInterval(() => {}, 250);
const ticker = setInterval(() => {
  if (status() !== "running") return;
  clearInterval(ticker);
  process.kill(process.pid, "SIGTERM");
}, 5);
const { record } = await run;
clearInterval(keepAlive);
console.log("record " + record.status + " " + record.exitReason);
`;
