#!/usr/bin/env node
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSandbox } from "@ai-hero/sandcastle";
import { ATTACHMENTS_DIR_NAME, AttachmentError, attachmentMounts, attachmentsPreamble, stageAttachments } from "./src/attachments.mjs";
import {
  BranchClaimError,
  branchForRun,
  cancelIfLive,
  claimBranch,
  createRunRecord,
  makeRunId,
  transitionRunRecord,
  writeRunRecord,
} from "./src/run-record.mjs";
import { EventLog } from "./src/events.mjs";
import { vitoDocker } from "./src/provider.mjs";
import { ProxyConfigError, proxySummaryOf, startCredProxy } from "./src/proxy.mjs";
import { DEFAULT_MODEL } from "./src/default-model.mjs";

export { DEFAULT_MODEL };
export const DEFAULT_IMAGE = "sandcastle:run-pi-in-colima-afk";
export const SESSION_DIR_IN_SANDBOX = "/home/agent/workspace/.sandcastle/pi-sessions";
const USAGE =
  'usage: node spawn-one.mjs "task text" [--run-id <id>] [--close] [--model <ref>] [--image <tag>] [--base <branch>] [--attachment <path>]... [--no-proxy]';

export const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export class SpawnArgsError extends Error {}

export function parseSpawnArgs(argv, defaults = {}) {
  const positional = [];
  const attachments = [];
  let close = false;
  let model = defaults.model;
  let image = defaults.image;
  let useProxy = defaults.useProxy ?? true;
  let runId = defaults.runId;
  let base = defaults.base;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--close") {
      close = true;
    } else if (arg === "--run-id") {
      runId = argv[++i];
      if (!runId) throw new SpawnArgsError("--run-id needs a value");
    } else if (arg === "--model") {
      model = argv[++i];
      if (!model) throw new SpawnArgsError("--model needs a value");
    } else if (arg === "--image") {
      image = argv[++i];
      if (!image) throw new SpawnArgsError("--image needs a value");
    } else if (arg === "--base") {
      base = argv[++i];
      if (!base) throw new SpawnArgsError("--base needs a value");
    } else if (arg === "--attachment") {
      const path = argv[++i];
      if (!path) throw new SpawnArgsError("--attachment needs a value");
      attachments.push(path);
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
  if (runId !== undefined && !RUN_ID_PATTERN.test(runId)) {
    throw new SpawnArgsError(
      `--run-id '${runId}' is not container-name safe (allowed: letters, digits, '_', '.', '-', starting alphanumeric)`,
    );
  }
  return { task, close, model, image, useProxy, runId, base, attachments };
}

export function makeAbort() {
  const abort = { requested: false, stopSandbox: null, announce: null };
  abort.whenRequested = new Promise((resolve) => {
    abort.announce = resolve;
  });
  return abort;
}

export function requestAbort(abort) {
  if (abort.requested) return false;
  abort.requested = true;
  abort.announce?.();
  return true;
}

export const CANCEL_SIGNALS = ["SIGTERM", "SIGINT"];

export function installCancelHandlers(abort, onRequest = null) {
  const handler = () => {
    if (!requestAbort(abort)) return;
    try {
      abort.onCancel?.();
    } catch {}
    try {
      abort.stopSandbox?.();
    } catch {}
    try {
      abort.stopSandboxSync?.();
    } catch {}
    try {
      abort.stopProxy?.();
    } catch {}
    onRequest?.();
  };
  abort.signalHandler = handler;
  for (const signal of CANCEL_SIGNALS) process.on(signal, handler);
  return () => {
    for (const signal of CANCEL_SIGNALS) process.removeListener(signal, handler);
    if (abort.signalHandler === handler) abort.signalHandler = null;
  };
}

export function signalListenerSnapshot() {
  return new Map(CANCEL_SIGNALS.map((signal) => [signal, new Set(process.listeners(signal))]));
}

export function dropSignalHandlersAddedSince(snapshot, abort) {
  const own = abort?.signalHandler;
  let dropped = 0;
  for (const signal of CANCEL_SIGNALS) {
    const before = snapshot?.get(signal) ?? new Set();
    for (const listener of process.listeners(signal)) {
      if (listener === own || before.has(listener)) continue;
      process.removeListener(signal, listener);
      dropped += 1;
    }
  }
  return dropped;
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

export async function branchExistsInRepo(repoRoot, branch) {
  try {
    await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repoRoot);
    return true;
  } catch {
    return false;
  }
}

async function revParseCommit(repoRoot, ref) {
  try {
    return (await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoRoot)).trim();
  } catch {
    return null;
  }
}

export class BaseBranchError extends Error {
  constructor(message) {
    super(message);
    this.name = "BaseBranchError";
  }
}

export async function resolveBaseBranch(repoRoot, requestedBase) {
  if (requestedBase !== undefined && requestedBase !== "") {
    const commit = await revParseCommit(repoRoot, requestedBase);
    if (commit === null) {
      throw new BaseBranchError(`base branch '${requestedBase}' does not exist — pass a branch or commit that resolves (git rev-parse --verify)`);
    }
    return { baseBranch: requestedBase, baseCommit: commit };
  }
  const name = (await runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot)).trim();
  if (name && name !== "HEAD") {
    const commit = await revParseCommit(repoRoot, `refs/heads/${name}`);
    if (commit === null) {
      throw new BaseBranchError(`the checked-out branch '${name}' has no commits — pass --base <branch>`);
    }
    return { baseBranch: name, baseCommit: commit };
  }
  return { baseBranch: null, baseCommit: await revParseHead(repoRoot) };
}

async function revParseHead(repoRoot) {
  try {
    return (await runGit(["rev-parse", "--verify", "--quiet", "HEAD"], repoRoot)).trim();
  } catch {
    throw new BaseBranchError("HEAD has no commits and no --base was given — pass --base <branch>");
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

function cancelPatch(sessionId, sessionCopy) {
  return {
    exitReason: "cancelled",
    ...(sessionId ? { sessionId } : {}),
    ...(sessionCopy ? { session: sessionCopy } : {}),
  };
}

function settleExec(exec) {
  return exec.then(
    (result) => ({ result }),
    (error) => ({ error }),
  );
}

function cancelledRecord(state, runsDir, runDir) {
  const sessionCopy = state.sandbox ? captureSessionFile(state.sandbox.worktreePath, join(runDir, "session.jsonl")) : null;
  state.record = cancelIfLive(state.record, cancelPatch(state.sessionId, sessionCopy));
  writeRunRecord(runsDir, state.record);
  return state;
}

function settleExit(record, exitCode, sessionId, sessionCopy) {
  return transitionRunRecord(record, exitCode === 0 ? "done" : "failed", {
    exitCode,
    exitReason: exitCode === 0 ? "pi exited 0" : `pi exited ${exitCode}`,
    sessionId,
    session: sessionCopy,
  });
}

function agentLineSink(events, state) {
  return (line) => {
    events.append(line);
    const id = extractSessionId(line);
    if (id) state.sessionId = id;
  };
}

function closeRecordOnSignal(state, { runsDir, runDir }) {
  if (!state.record) return;
  const sessionCopy = state.sandbox ? captureSessionFile(state.sandbox.worktreePath, join(runDir, "session.jsonl")) : null;
  const patched = cancelIfLive(state.record, cancelPatch(state.sessionId, sessionCopy));
  if (patched === state.record) return;
  state.record = patched;
  writeRunRecord(runsDir, state.record);
}

async function runAgent({
  record,
  task,
  runsDir,
  repoRoot,
  model,
  branch,
  baseCommit,
  runDir,
  runId,
  createdAt,
  providerFactory,
  createSandboxImpl,
  now,
  proxySummary,
  events,
  abort,
}) {
  const state = { record, sandbox: null, identity: null, exitCode: null, sessionId: null, failure: null };
  abort.onCancel = () => closeRecordOnSignal(state, { runsDir, runDir });
  try {
    if (abort.requested) {
      state.record = cancelIfLive(state.record, { exitReason: "cancelled" });
      writeRunRecord(runsDir, state.record);
      return state;
    }
    state.record = transitionRunRecord(state.record, "running", {
      startedAt: now().toISOString(),
      ...(proxySummary ? { proxy: proxySummary } : {}),
    });
    writeRunRecord(runsDir, state.record);
    state.identity = await providerFactory({
      runId,
      task,
      createdAt,
      env: { PI_CODING_AGENT_SESSION_DIR: SESSION_DIR_IN_SANDBOX },
    });
    abort.stopSandbox = () => state.identity?.stop?.();
    abort.stopSandboxSync = () => state.identity?.stopSync?.();
    const signalsBeforeSandbox = signalListenerSnapshot();
    state.sandbox = await createSandboxImpl({ branch, baseBranch: baseCommit, sandbox: state.identity.provider, cwd: repoRoot });
    dropSignalHandlersAddedSince(signalsBeforeSandbox, abort);
    state.record = { ...state.record, worktree: state.sandbox.worktreePath };
    writeRunRecord(runsDir, state.record);
    if (abort.requested) {
      state.record = cancelIfLive(state.record, cancelPatch(state.sessionId, null));
      writeRunRecord(runsDir, state.record);
      return state;
    }
    const stdin = attachmentsPreamble(state.record.attachments) + task;
    const outcome = await Promise.race([
      settleExec(
        state.sandbox.exec(piPrintCommand(model), {
          stdin,
          onLine: agentLineSink(events, state),
        }),
      ),
      abort.whenRequested.then(() => ({ aborted: true })),
    ]);
    if (outcome.aborted) return cancelledRecord(state, runsDir, runDir);
    if (outcome.error) throw outcome.error;
    const result = outcome.result;
    state.exitCode = result.exitCode;
    const sessionCopy = captureSessionFile(state.sandbox.worktreePath, join(runDir, "session.jsonl"));
    state.record = abort.requested
      ? cancelIfLive(state.record, cancelPatch(state.sessionId, sessionCopy))
      : settleExit(state.record, state.exitCode, state.sessionId, sessionCopy);
    writeRunRecord(runsDir, state.record);
  } catch (e) {
    state.failure = e;
  }
  return state;
}

function failRecord(runsDir, record, failure, exitCode, sessionId, abort) {
  if (["queued", "running"].includes(record.status)) {
    record = abort.requested
      ? cancelIfLive(record, { exitReason: "cancelled" })
      : transitionRunRecord(record, "failed", {
          exitCode,
          exitReason: String(failure?.message ?? failure).slice(0, 2000),
          sessionId,
        });
  }
  writeRunRecord(runsDir, record);
  return record;
}

async function disposeSandbox({ sandbox, identity, close, runsDir, record, out }) {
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
  return record;
}

export async function runSpawn({
  task,
  runsDir,
  repoRoot,
  model,
  close = false,
  runId = makeRunId(),
  base,
  attachments = [],
  providerFactory,
  proxySummary = null,
  createSandboxImpl = createSandbox,
  now = () => new Date(),
  out = process.stdout,
  abort = makeAbort(),
  handleSignals = true,
}) {
  const detach = handleSignals
    ? installCancelHandlers(abort, () => out.write(`cancel requested: closing run ${runId} as cancelled\n`))
    : () => {};
  try {
    const resolvedBase = await resolveBaseBranch(repoRoot, base);
    const branch = branchForRun(runId);
    claimBranch(runsDir, branch, { existsInRepo: await branchExistsInRepo(repoRoot, branch) });
    const stagedAttachments = stageAttachments(runsDir, runId, attachments);
    const createdAt = now().toISOString();
    let record = createRunRecord({
      runId,
      task,
      createdAt,
      baseBranch: resolvedBase.baseBranch,
      baseCommit: resolvedBase.baseCommit,
      attachments: stagedAttachments,
      model,
    });
    const recordFile = writeRunRecord(runsDir, record);
    const runDir = join(runsDir, runId);
    const eventsFile = join(runDir, "events.ndjson");
    out.write(`record: ${recordFile}\n`);
    out.write(`events: ${eventsFile}\n`);
    const events = EventLog.open(eventsFile);

    const state = await runAgent({
      record,
      task,
      runsDir,
      repoRoot,
      model,
      branch,
      baseCommit: resolvedBase.baseCommit,
      runDir,
      runId,
      createdAt,
      providerFactory,
      createSandboxImpl,
      now,
      proxySummary,
      events,
      abort,
    });
    record = state.failure
      ? failRecord(runsDir, state.record, state.failure, state.exitCode, state.sessionId, abort)
      : state.record;
    if (state.sandbox) {
      record = await disposeSandbox({ sandbox: state.sandbox, identity: state.identity, close, runsDir, record, out });
    }
    out.write(JSON.stringify(record, null, 2) + "\n");
    return { record, failure: state.failure };
  } finally {
    detach();
  }
}

export function makeProviderFactory({ imageName, mounts, attachmentsDirFor = null, proxy, deps = {} }) {
  return ({ runId, task, createdAt, env }) =>
    vitoDocker(
      {
        runId,
        task,
        createdAt,
        imageName,
        mounts: [...mounts, ...attachmentMounts(attachmentsDirFor?.(runId))],
        noSignalHandlers: true,
        env: { ...env, ...(proxy?.env ?? {}) },
        network: proxy?.network,
      },
      deps,
    );
}

function spawnArgsOrUsage(argv, err) {
  try {
    return parseSpawnArgs(argv, {
      model: process.env.VITO_MODEL || DEFAULT_MODEL,
      image: process.env.VITO_IMAGE || DEFAULT_IMAGE,
      useProxy: true,
    });
  } catch (e) {
    err.write(`${e?.message ?? e}\n`);
    return null;
  }
}

function modelsJsonPath(repoRoot) {
  return join(repoRoot, ".sandcastle", "models.json");
}

function missingModelsConfig(modelsJson, err) {
  if (existsSync(modelsJson)) return false;
  err.write(
    `ERROR: ${modelsJson} missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).\n`,
  );
  return true;
}

function configMounts(repoRoot) {
  const mounts = [
    { hostPath: modelsJsonPath(repoRoot), sandboxPath: "/home/agent/.sandcastle-config/models.json", readonly: true },
  ];
  const advisorJson = join(repoRoot, ".sandcastle", "advisor.json");
  if (existsSync(advisorJson)) {
    mounts.push({ hostPath: advisorJson, sandboxPath: "/home/agent/.sandcastle-config/advisor.json", readonly: true });
  }
  return mounts;
}

async function startProxyIfRequested(args, deps) {
  if (!args.useProxy) return null;
  return (deps.startProxy ?? startCredProxy)({ storeDir: deps.storeDir, noSignalHandlers: true });
}

function orchestrationExit(e, err) {
  if (e instanceof BranchClaimError) {
    err.write(`${e.message}\n`);
    return 1;
  }
  if (e instanceof BaseBranchError) {
    err.write(`ERROR: ${e.message}\n`);
    return 1;
  }
  if (e instanceof AttachmentError) {
    err.write(`ERROR: ${e.message}\n`);
    return 1;
  }
  if (e instanceof ProxyConfigError) {
    err.write(`ERROR: ${e.message}\n`);
    return 1;
  }
  throw e;
}

async function teardownProxy(proxy, err) {
  if (!proxy) return;
  try {
    await proxy.teardown();
  } catch (e) {
    err.write(`proxy teardown failed: ${e?.message ?? e}\n`);
  }
}

function reportRunResult(result, err) {
  if (result.record.status === "failed") {
    err.write(`run ${result.record.id} failed: ${result.record.exitReason}\n`);
  }
  return 0;
}

async function orchestrateSpawn(args, ctx) {
  const abort = makeAbort();
  const detach = installCancelHandlers(abort, () => ctx.err.write(`cancel requested: closing run as cancelled\n`));
  let proxy = null;
  try {
    proxy = await startProxyIfRequested(args, ctx.deps);
    abort.stopProxy = () => void proxy?.teardown?.();
    const result = await runSpawn({
      task: args.task,
      runsDir: ctx.runsDir,
      repoRoot: ctx.repoRoot,
      model: args.model,
      close: args.close,
      runId: args.runId,
      base: args.base,
      attachments: args.attachments,
      providerFactory: makeProviderFactory({
        imageName: args.image,
        mounts: configMounts(ctx.repoRoot),
        attachmentsDirFor: (runId) => join(ctx.runsDir, runId, ATTACHMENTS_DIR_NAME),
        proxy,
        deps: ctx.deps.docker ?? {},
      }),
      proxySummary: proxySummaryOf(proxy),
      createSandboxImpl: ctx.deps.createSandboxImpl,
      now: ctx.deps.now,
      out: ctx.out,
      abort,
      handleSignals: false,
    });
    return reportRunResult(result, ctx.err);
  } catch (e) {
    return orchestrationExit(e, ctx.err);
  } finally {
    detach();
    await teardownProxy(proxy, ctx.err);
  }
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const orchestratorDir = import.meta.dirname;
  const repoRoot = deps.repoRoot ?? resolve(orchestratorDir, "..", "..");
  const runsDir = deps.runsDir ?? join(orchestratorDir, ".runs");
  const out = deps.out ?? process.stdout;
  const err = deps.err ?? process.stderr;
  const args = spawnArgsOrUsage(argv, err);
  if (!args) return 2;
  if (missingModelsConfig(modelsJsonPath(repoRoot), err)) return 2;
  return orchestrateSpawn(args, { deps, repoRoot, runsDir, out, err });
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
