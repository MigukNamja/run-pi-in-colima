import { join } from "node:path";
import { attachmentsPreamble } from "./attachments.mjs";
import { cancelIfLive, transitionRunRecord, writeRunRecord } from "./run-record.mjs";
import { SESSION_DIR_IN_SANDBOX } from "./spawn-args.mjs";
import { dropSignalHandlersAddedSince, signalListenerSnapshot } from "./spawn-cancel.mjs";
import { captureSessionFile } from "./spawn-git.mjs";
import { agentLineSink, piPrintCommand } from "./spawn-pi.mjs";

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

function closeRecordOnSignal(state, { runsDir, runDir }) {
  if (!state.record) return;
  const sessionCopy = state.sandbox ? captureSessionFile(state.sandbox.worktreePath, join(runDir, "session.jsonl")) : null;
  const patched = cancelIfLive(state.record, cancelPatch(state.sessionId, sessionCopy));
  if (patched === state.record) return;
  state.record = patched;
  writeRunRecord(runsDir, state.record);
}

async function beginRunning(state, ctx) {
  state.record = transitionRunRecord(state.record, "running", {
    startedAt: ctx.now().toISOString(),
    ...(ctx.proxySummary ? { proxy: ctx.proxySummary } : {}),
  });
  writeRunRecord(ctx.runsDir, state.record);
}

async function openSandbox(state, ctx) {
  state.identity = await ctx.providerFactory({
    runId: ctx.runId,
    task: ctx.task,
    createdAt: ctx.createdAt,
    env: { PI_CODING_AGENT_SESSION_DIR: SESSION_DIR_IN_SANDBOX },
  });
  ctx.abort.stopSandbox = () => state.identity?.stop?.();
  ctx.abort.stopSandboxSync = () => state.identity?.stopSync?.();
  const signalsBeforeSandbox = signalListenerSnapshot();
  state.sandbox = await ctx.createSandboxImpl({ branch: ctx.branch, baseBranch: ctx.baseCommit, sandbox: state.identity.provider, cwd: ctx.repoRoot });
  dropSignalHandlersAddedSince(signalsBeforeSandbox, ctx.abort);
  state.record = { ...state.record, worktree: state.sandbox.worktreePath };
  writeRunRecord(ctx.runsDir, state.record);
}

function settleAgentOutcome(state, ctx, outcome) {
  if (outcome.aborted) return cancelledRecord(state, ctx.runsDir, ctx.runDir);
  if (outcome.error) throw outcome.error;
  state.exitCode = outcome.result.exitCode;
  const sessionCopy = captureSessionFile(state.sandbox.worktreePath, join(ctx.runDir, "session.jsonl"));
  state.record = ctx.abort.requested
    ? cancelIfLive(state.record, cancelPatch(state.sessionId, sessionCopy))
    : settleExit(state.record, state.exitCode, state.sessionId, sessionCopy);
  writeRunRecord(ctx.runsDir, state.record);
}

export async function runAgent({ record, task, runsDir, repoRoot, model, branch, baseCommit, runDir, runId, createdAt, providerFactory, createSandboxImpl, now, proxySummary, events, abort }) {
  const ctx = { task, runsDir, repoRoot, model, branch, baseCommit, runDir, runId, createdAt, providerFactory, createSandboxImpl, now, proxySummary, events, abort };
  const state = { record, sandbox: null, identity: null, exitCode: null, sessionId: null, failure: null };
  abort.onCancel = () => closeRecordOnSignal(state, { runsDir, runDir });
  try {
    if (abort.requested) {
      state.record = cancelIfLive(state.record, { exitReason: "cancelled" });
      writeRunRecord(runsDir, state.record);
      return state;
    }
    await beginRunning(state, ctx);
    await openSandbox(state, ctx);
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
    settleAgentOutcome(state, ctx, outcome);
  } catch (e) {
    state.failure = e;
  }
  return state;
}
