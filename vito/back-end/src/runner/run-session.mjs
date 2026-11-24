import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startGateway } from "../../agent-gateway/src/gateway.mjs";
import { EventLog } from "../../../orchestrator/src/events.mjs";
import { cancelIfLive, createRunRecord, readRunRecord, transitionRunRecord, writeRunRecord } from "../../../orchestrator/src/run-record.mjs";
import { ATTACHMENTS_DIR_NAME, attachmentsPreamble, stageAttachments } from "../../../orchestrator/src/attachments.mjs";
import { createRunClone } from "../../../orchestrator/src/handback.mjs";
import { extractSessionId } from "../../../orchestrator/src/spawn-pi.mjs";
import { resolveBaseBranch, runGit } from "../../../orchestrator/src/spawn-git.mjs";
import { runGatewayHandlers } from "./run-gateway.mjs";
import { startStepRunner } from "./runner-launch.mjs";

export const RUN_ISSUE = 0;

function loadRecord({ runsDir, runId, task, model, now }) {
  try {
    return readRunRecord(runsDir, runId);
  } catch {
    return createRunRecord({ runId, task, model, createdAt: now().toISOString() });
  }
}

async function prepareClone({ repoRoot, runDir, runId, base }) {
  const resolved = await resolveBaseBranch(repoRoot, base);
  const cloneDir = join(runDir, "clone");
  rmSync(cloneDir, { recursive: true, force: true });
  await createRunClone({ repoRoot, dest: cloneDir });
  await runGit(["checkout", "--quiet", "-b", `vito/${runId}`, resolved.baseCommit], cloneDir);
  return { resolved, cloneDir };
}

function settle(record, { cancelled, code, sessionId }) {
  if (cancelled) return cancelIfLive(record, { exitReason: "cancelled", sessionId });
  return transitionRunRecord(record, code === 0 ? "done" : "failed", { exitCode: code, exitReason: code === 0 ? "pi exited 0" : `pi exited ${code}`, sessionId });
}

function exitOf(child) {
  return new Promise((resolve) => {
    child.on("error", () => resolve(1));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function launch(ctx, deps) {
  const { o, runDir, cloneDir, events, state, gateway } = ctx;
  const runner = await startStepRunner({
    runId: o.runId, issue: RUN_ISSUE, image: o.image, repoRoot: o.repoRoot, cloneDir, sessionDir: join(runDir, "session"),
    modelsJson: o.modelsJson, attachmentsDir: ctx.attachmentsDir, uid: o.uid, gid: o.gid, model: o.model, gateway, storeDir: o.storeDir,
    steerFile: join(runDir, "steer.ndjson"), steerPollMs: o.steerPollMs,
    onLine: (line) => {
      events.append(line);
      state.sessionId = extractSessionId(line) ?? state.sessionId;
      if (/"type"\s*:\s*"agent_settled"/.test(line)) state.runner?.chat.close();
    },
  }, deps);
  state.runner = runner;
  return runner;
}

export async function runSandboxed(o, deps = {}) {
  const now = o.now ?? (() => new Date());
  const runDir = join(o.runsDir, o.runId);
  mkdirSync(runDir, { recursive: true });
  let record = loadRecord({ runsDir: o.runsDir, runId: o.runId, task: o.task, model: o.model, now });
  record = transitionRunRecord(record, "running", { startedAt: now().toISOString() });
  writeRunRecord(o.runsDir, record);
  const state = { cancelled: false, sessionId: null, runner: null };
  const cancel = () => {
    state.cancelled = true;
    state.runner?.stop();
  };
  deps.onCancelHandle?.(cancel);
  const gateway = await startGateway({ handlers: runGatewayHandlers({ runId: o.runId, task: o.task, runDir, now }) });
  let code = 1;
  let failure = null;
  try {
    const { resolved, cloneDir } = await prepareClone({ repoRoot: o.repoRoot, runDir, runId: o.runId, base: o.base });
    record = { ...record, baseBranch: resolved.baseBranch, baseCommit: resolved.baseCommit, worktree: cloneDir };
    writeRunRecord(o.runsDir, record);
    const events = EventLog.open(join(runDir, "events.ndjson"));
    const attachments = stageAttachments(o.runsDir, o.runId, o.attachments);
    record = { ...record, attachments };
    writeRunRecord(o.runsDir, record);
    const ctx = { o, runDir, cloneDir, events, state, gateway, attachmentsDir: join(runDir, ATTACHMENTS_DIR_NAME) };
    const runner = await launch(ctx, deps);
    if (state.cancelled) runner.stop();
    runner.chat.send({ type: "prompt", message: attachmentsPreamble(attachments) + o.task });
    code = await exitOf(runner.child);
    await runner.teardown();
  } catch (e) {
    failure = e;
    await state.runner?.teardown();
  } finally {
    await gateway?.stop();
  }
  record = failure && !state.cancelled
    ? transitionRunRecord(record, "failed", { exitReason: String(failure?.message ?? failure).slice(0, 2000) })
    : settle(record, { cancelled: state.cancelled, code, sessionId: state.sessionId });
  writeRunRecord(o.runsDir, record);
  return { record, failure };
}
