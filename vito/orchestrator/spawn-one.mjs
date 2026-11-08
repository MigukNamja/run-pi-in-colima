#!/usr/bin/env node
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSandbox } from "@ai-hero/sandcastle";
import {
  BranchClaimError,
  branchForRun,
  claimBranch,
  createRunRecord,
  makeRunId,
  transitionRunRecord,
  writeRunRecord,
} from "./src/run-record.mjs";
import { EventLog } from "./src/events.mjs";
import { vitoDocker } from "./src/provider.mjs";
import { ProxyConfigError, proxySummaryOf, startCredProxy } from "./src/proxy.mjs";

export const DEFAULT_MODEL = "greenpt/glm-5.3-flash:medium";
export const DEFAULT_IMAGE = "sandcastle:run-pi-in-colima-afk";
export const SESSION_DIR_IN_SANDBOX = "/home/agent/workspace/.sandcastle/pi-sessions";
const USAGE =
  'usage: node spawn-one.mjs "task text" [--close] [--model <ref>] [--image <tag>] [--no-proxy]';

export class SpawnArgsError extends Error {}

export function parseSpawnArgs(argv, defaults = {}) {
  const positional = [];
  let close = false;
  let model = defaults.model;
  let image = defaults.image;
  let useProxy = defaults.useProxy ?? true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--close") {
      close = true;
    } else if (arg === "--model") {
      model = argv[++i];
      if (!model) throw new SpawnArgsError("--model needs a value");
    } else if (arg === "--image") {
      image = argv[++i];
      if (!image) throw new SpawnArgsError("--image needs a value");
    } else if (arg === "--no-proxy") {
      useProxy = false;
    } else if (arg.startsWith("--")) {
      throw new SpawnArgsError(`unknown flag '${arg}' — ${USAGE}`);
    } else {
      positional.push(arg);
    }
  }
  const task = positional.join(" ").trim();
  if (!task) throw new SpawnArgsError(USAGE);
  return { task, close, model, image, useProxy };
}

function shellSingleQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

export function piPrintCommand(model) {
  return `pi -p --mode json --model ${shellSingleQuote(model)}`;
}

export function extractSessionId(line) {
  if (typeof line !== "string" || !line.startsWith("{")) return null;
  try {
    const obj = JSON.parse(line);
    if (obj.type === "session" && typeof obj.id === "string") return obj.id;
  } catch {}
  return null;
}

export function runGit(args, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile("git", args, { cwd }, (error, stdout, stderr) => {
      if (error) {
        rejectPromise(new Error(`git ${args.join(" ")} failed: ${stderr?.toString() || error.message}`));
      } else {
        resolvePromise(String(stdout));
      }
    });
  });
}

export async function ensureBranchExists(branch, repoRoot) {
  try {
    await runGit(["rev-parse", "--verify", `refs/heads/${branch}`], repoRoot);
  } catch {
    await runGit(["branch", branch], repoRoot);
  }
}

export function captureSessionFile(worktreePath, targetFile) {
  const dir = join(worktreePath, ".sandcastle", "pi-sessions");
  if (!existsSync(dir)) return null;
  let newest = null;
  let newestMtime = -1;
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".jsonl")) continue;
    const full = join(dir, entry);
    const mtime = statSync(full).mtimeMs;
    if (mtime > newestMtime) {
      newestMtime = mtime;
      newest = full;
    }
  }
  if (!newest) return null;
  copyFileSync(newest, targetFile);
  return targetFile;
}

export async function runSpawn({
  task,
  runsDir,
  repoRoot,
  model,
  close = false,
  runId = makeRunId(),
  providerFactory,
  proxySummary = null,
  createSandboxImpl = createSandbox,
  now = () => new Date(),
  out = process.stdout,
}) {
  const branch = branchForRun(runId);
  claimBranch(runsDir, branch);
  const createdAt = now().toISOString();
  let record = createRunRecord({ runId, task, createdAt });
  const recordFile = writeRunRecord(runsDir, record);
  const runDir = join(runsDir, runId);
  const eventsFile = join(runDir, "events.ndjson");
  out.write(`record: ${recordFile}\n`);
  out.write(`events: ${eventsFile}\n`);
  const events = EventLog.open(eventsFile);

  let sandbox = null;
  let identity = null;
  let sessionId = null;
  let exitCode = null;
  let failure = null;
  try {
    record = transitionRunRecord(record, "running", {
      startedAt: now().toISOString(),
      ...(proxySummary ? { proxy: proxySummary } : {}),
    });
    writeRunRecord(runsDir, record);
    identity = await providerFactory({
      runId,
      task,
      createdAt,
      env: { PI_CODING_AGENT_SESSION_DIR: SESSION_DIR_IN_SANDBOX },
    });
    await ensureBranchExists(branch, repoRoot);
    sandbox = await createSandboxImpl({ branch, sandbox: identity.provider, cwd: repoRoot });
    record = { ...record, worktree: sandbox.worktreePath };
    writeRunRecord(runsDir, record);
    const result = await sandbox.exec(piPrintCommand(model), {
      stdin: task,
      onLine: (line) => {
        events.append(line);
        const id = extractSessionId(line);
        if (id) sessionId = id;
      },
    });
    exitCode = result.exitCode;
    const sessionCopy = captureSessionFile(sandbox.worktreePath, join(runDir, "session.jsonl"));
    record = transitionRunRecord(record, exitCode === 0 ? "done" : "failed", {
      exitCode,
      exitReason: exitCode === 0 ? "pi exited 0" : `pi exited ${exitCode}`,
      sessionId,
      session: sessionCopy,
    });
    writeRunRecord(runsDir, record);
  } catch (e) {
    failure = e;
  }
  if (failure) {
    if (["queued", "running"].includes(record.status)) {
      record = transitionRunRecord(record, "failed", {
        exitCode,
        exitReason: String(failure?.message ?? failure).slice(0, 2000),
        sessionId,
      });
    }
    writeRunRecord(runsDir, record);
  }
  if (sandbox) {
    if (close) {
      try {
        const closed = await sandbox.close();
        if (closed?.preservedWorktreePath) {
          record = { ...record, worktree: closed.preservedWorktreePath };
        }
      } catch (e) {
        out.write(`close failed: ${e?.message ?? e}\n`);
      }
    } else if (identity?.stop) {
      await identity.stop();
    }
    writeRunRecord(runsDir, record);
  }
  out.write(JSON.stringify(record, null, 2) + "\n");
  return { record, failure };
}

export function makeProviderFactory({ imageName, mounts, proxy, deps = {} }) {
  return ({ runId, task, createdAt, env }) =>
    vitoDocker(
      {
        runId,
        task,
        createdAt,
        imageName,
        mounts,
        env: { ...env, ...(proxy?.env ?? {}) },
        network: proxy?.network,
      },
      deps,
    );
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const orchestratorDir = import.meta.dirname;
  const repoRoot = deps.repoRoot ?? resolve(orchestratorDir, "..", "..");
  const runsDir = deps.runsDir ?? join(orchestratorDir, ".runs");
  const out = deps.out ?? process.stdout;
  const err = deps.err ?? process.stderr;
  let args;
  try {
    args = parseSpawnArgs(argv, {
      model: process.env.VITO_MODEL || DEFAULT_MODEL,
      image: process.env.VITO_IMAGE || DEFAULT_IMAGE,
      useProxy: true,
    });
  } catch (e) {
    err.write(`${e?.message ?? e}\n`);
    return 2;
  }
  const modelsJson = join(repoRoot, ".sandcastle", "models.json");
  if (!existsSync(modelsJson)) {
    err.write(
      `ERROR: ${modelsJson} missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).\n`,
    );
    return 2;
  }
  const advisorJson = join(repoRoot, ".sandcastle", "advisor.json");
  const configMounts = () => {
    const mounts = [
      { hostPath: modelsJson, sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
    ];
    if (existsSync(advisorJson)) {
      mounts.push({ hostPath: advisorJson, sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true });
    }
    return mounts;
  };
  let proxy = null;
  let result;
  try {
    if (args.useProxy) {
      proxy = await (deps.startProxy ?? startCredProxy)({ storeDir: deps.storeDir });
    }
    result = await runSpawn({
      task: args.task,
      runsDir,
      repoRoot,
      model: args.model,
      close: args.close,
      providerFactory: makeProviderFactory({
        imageName: args.image,
        mounts: configMounts(),
        proxy,
        deps: deps.docker ?? {},
      }),
      proxySummary: proxySummaryOf(proxy),
      createSandboxImpl: deps.createSandboxImpl,
      now: deps.now,
      out,
    });
  } catch (e) {
    if (e instanceof BranchClaimError) {
      err.write(`${e.message}\n`);
      return 1;
    }
    if (e instanceof ProxyConfigError) {
      err.write(`ERROR: ${e.message}\n`);
      return 1;
    }
    throw e;
  } finally {
    if (proxy) {
      try {
        await proxy.teardown();
      } catch (e) {
        err.write(`proxy teardown failed: ${e?.message ?? e}\n`);
      }
    }
  }
  if (result.record.status === "failed") {
    err.write(`run ${result.record.id} failed: ${result.record.exitReason}\n`);
  }
  return 0;
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(e?.stack ?? String(e));
      process.exitCode = 1;
    },
  );
}
