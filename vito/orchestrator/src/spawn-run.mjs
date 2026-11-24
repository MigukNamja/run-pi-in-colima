import { createSandbox } from "@ai-hero/sandcastle";
import { join } from "node:path";
import { stageAttachments } from "./attachments.mjs";
import { EventLog } from "./events.mjs";
import { branchForRun, cancelIfLive, claimBranch, createRunRecord, makeRunId, readRunRecords, transitionRunRecord, writeRunRecord } from "./run-record.mjs";
import { makeAbort, installCancelHandlers } from "./spawn-cancel.mjs";
import { branchExistsInRepo, resolveBaseBranch } from "./spawn-git.mjs";
import { recoverRunBranch } from "./spawn-handback.mjs";
import { runAgent } from "./spawn-runagent.mjs";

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

async function prepareRun({ task, runsDir, repoRoot, model, runId, base, attachments, now }) {
  const resolvedBase = await resolveBaseBranch(repoRoot, base);
  const branch = branchForRun(runId);
  const queued = readRunRecords(runsDir).find((r) => r.id === runId && r.status === "queued");
  if (!queued) claimBranch(runsDir, branch, { existsInRepo: await branchExistsInRepo(repoRoot, branch) });
  const stagedAttachments = stageAttachments(runsDir, runId, attachments);
  const createdAt = queued?.createdAt ?? now().toISOString();
  const record = createRunRecord({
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
  return { resolvedBase, branch, createdAt, record, recordFile, runDir };
}

async function finishRun(state, { runsDir, close, out, abort, runId, branch, fetchImpl }) {
  let record = state.failure
    ? failRecord(runsDir, state.record, state.failure, state.exitCode, state.sessionId, abort)
    : state.record;
  if (state.sandbox) {
    await recoverRunBranch({ sandbox: state.sandbox, branch, runsDir, runId, out, fetchImpl });
    record = await disposeSandbox({ sandbox: state.sandbox, identity: state.identity, close, runsDir, record, out });
  }
  out.write(JSON.stringify(record, null, 2) + "\n");
  return { record, failure: state.failure };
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
  handbackFetchImpl,
}) {
  const detach = handleSignals
    ? installCancelHandlers(abort, () => out.write(`cancel requested: closing run ${runId} as cancelled\n`))
    : () => {};
  try {
    const prep = await prepareRun({ task, runsDir, repoRoot, model, runId, base, attachments, now });
    const eventsFile = join(prep.runDir, "events.ndjson");
    out.write(`record: ${prep.recordFile}\n`);
    out.write(`events: ${eventsFile}\n`);
    const events = EventLog.open(eventsFile);
    const state = await runAgent({
      record: prep.record,
      task,
      runsDir,
      repoRoot,
      model,
      branch: prep.branch,
      baseCommit: prep.resolvedBase.baseCommit,
      runDir: prep.runDir,
      runId,
      createdAt: prep.createdAt,
      providerFactory,
      createSandboxImpl,
      now,
      proxySummary,
      events,
      abort,
    });
    return finishRun(state, { runsDir, close, out, abort, runId, branch: prep.branch, fetchImpl: handbackFetchImpl });
  } finally {
    detach();
  }
}
