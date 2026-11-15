import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { vitoDocker } from "../src/provider.mjs";

export function mountFixturePath() {
  const dir = mkdtempSync(join(tmpdir(), "vito-mount-fixture-"));
  const hostFile = join(dir, "hostname");
  writeFileSync(hostFile, "fixture\n");
  return hostFile;
}

export function fakeRunDocker(log, responses = {}) {
  return async (args) => {
    log.push(args);
    const key = args[0];
    if (key === "ps") return responses.ps ?? "";
    if (key === "image") return responses.image ?? "";
    if (key === "run") return responses.run ?? "abc123deadbeef";
    if (responses.throwOn === key) throw new Error(responses.throwMessage ?? `docker ${key} failed`);
    return "";
  };
}

export function fakeSpawn(log) {
  return (file, args, opts) => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    const stdinWrites = [];
    const call = { file, args, opts, proc, stdinWrites, stdinEnded: false };
    proc.stdin = {
      write: (chunk) => stdinWrites.push(chunk),
      end: () => {
        call.stdinEnded = true;
      },
    };
    log.push(call);
    return proc;
  };
}

export function execFixture(runId, vitoOptions = {}) {
  const dockerLog = [];
  const spawnLog = [];
  const { provider } = vitoDocker(
    { runId, task: "t", createdAt: "c", noSignalHandlers: true, ...vitoOptions },
    { runDocker: fakeRunDocker(dockerLog), spawnImpl: fakeSpawn(spawnLog) },
  );
  return { provider, dockerLog, spawnLog };
}

export const CREATE_OPTIONS = {
  worktreePath: "/repo/.sandcastle/worktrees/vito-run1",
  hostRepoPath: "/repo",
  mounts: [{ hostPath: "/repo/.sandcastle/worktrees/vito-run1", sandboxPath: "/home/agent/workspace" }],
  env: { PI_CODING_AGENT_SESSION_DIR: "/home/agent/workspace/.sandcastle/pi-sessions" },
};

export function runArgsOf(log) {
  return log.find((args) => args[0] === "run");
}

export function flagValue(args, flag) {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}
