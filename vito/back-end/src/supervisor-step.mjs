import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startGateway } from "../agent-gateway/src/gateway.mjs";
import { createRunClone, fetchRunBranch } from "../../orchestrator/src/handback.mjs";
import { readRunRecord, transitionRunRecord, writeRunRecord, TERMINAL_STATUSES } from "../../orchestrator/src/run-record.mjs";
import { runGit } from "../../orchestrator/src/spawn-git.mjs";
import { stepContainerName } from "./runner/runner-args.mjs";
import { startStepRunner } from "./runner/runner-launch.mjs";
import { wireChild } from "./supervisor-child.mjs";

export const DEFAULT_STEP_IMAGE = "sandcastle:run-pi-in-colima-afk";

export function createStepLauncher({ repoRoot, runsDir, modelsJson, image = DEFAULT_STEP_IMAGE, storeDir, gateway, uid = process.getuid?.() ?? 0, gid = process.getgid?.() ?? 0, steerPollMs, deps = {} }) {
  let gatewayPromise = null;
  const getGateway = () => gateway ?? (gatewayPromise ??= startGateway({ handlers: {} }));
  const launcher = async (record) => {
    const owner = record.request?.resumeOf ?? record.id;
    const cloneDir = join(runsDir, owner, "clone");
    const sessionDir = join(runsDir, owner, "session");
    const resume = owner !== record.id && existsSync(join(cloneDir, ".git"));
    const place = resume ? owner : record.id;
    const dirs = { cloneDir: join(runsDir, place, "clone"), sessionDir: join(runsDir, place, "session") };
    if (!resume) {
      await (deps.createClone ?? createRunClone)({ repoRoot, dest: dirs.cloneDir });
      await (deps.createBranch ?? ((dir, b, base) => runGit(["checkout", "-b", b, base], dir)))(dirs.cloneDir, record.branch, record.baseCommit ?? record.request?.base ?? "HEAD");
    }
    const gw = await getGateway();
    if (!gw) throw new Error("the agent gateway could not start");
    const handle = await (deps.start ?? startStepRunner)({
      runId: record.id, issue: record.request?.issue ?? null, image, repoRoot, ...dirs, modelsJson, storeDir, uid, gid, gateway: gw,
      model: record.model ?? undefined, resume, steerFile: join(runsDir, record.id, "steer.ndjson"), steerPollMs,
    }, deps.runner);
    if (!resume) handle.chat.send({ type: "prompt", message: record.task });
    handle.child.stdout?.on("data", () => handle.chat.state.settled && handle.chat.close());
    return { ...handle, fetchBranch: deps.fetchBranch, clonePath: dirs.cloneDir, resumed: resume };
  };
  launcher.cleanup = (runId) => (deps.runDocker ?? ((a) => spawn("docker", a, { stdio: "ignore" })))(["rm", "-f", stepContainerName(runId)]);
  launcher.dispose = async () => (await gatewayPromise)?.stop();
  return launcher;
}

function settleStatus(live, code, error, handbackError) {
  if (live.cancelRequested) return ["cancelled", "cancelled"];
  if (error) return ["failed", `step runner failed: ${error.message}`];
  if (code !== 0) return ["failed", `step container exited ${code}`];
  if (handbackError) return ["failed", `hand-back failed: ${handbackError.message}`];
  return ["done", "step container exited 0"];
}

async function handBack(runsDir, record, handle) {
  if (!handle) return null;
  try {
    await (handle.fetchBranch ?? fetchRunBranch)({ clonePath: handle.clonePath, target: join(runsDir, record.id, "repo.git"), branch: record.branch });
    return null;
  } catch (e) {
    return e;
  }
}

async function settle({ runsDir, live, handle, code, error }) {
  let record = readRunRecord(runsDir, live.id);
  try {
    if (TERMINAL_STATUSES.includes(record.status)) return;
    const handbackError = await handBack(runsDir, record, handle);
    const [status, exitReason] = settleStatus(live, code, error, handbackError);
    record = transitionRunRecord(record, status, { exitCode: code ?? null, exitReason });
    writeRunRecord(runsDir, record);
  } finally {
    await handle?.teardown();
  }
}

export function superviseStep({ launch, runsDir, live, out, err, onExit }) {
  const record = readRunRecord(runsDir, live.id);
  let handle = null;
  const finish = (code, signal, error) => settle({ runsDir, live, handle, code, error }).catch((e) => err.write(`steward: settling run ${live.id} failed — ${e?.message ?? e}\n`)).then(() => onExit(code, signal, error));
  const fail = (error) => {
    live.stderr = String(error?.message ?? error);
    handle?.stop?.();
    finish(null, null, error);
  };
  launch(record).then((started) => {
    handle = started;
    live.step = started;
    if (live.cancelRequested) started.stop();
    try {
      writeRunRecord(runsDir, transitionRunRecord(readRunRecord(runsDir, live.id), "running", { branch: record.branch }));
      out.write(`steward: spawned run ${live.id} in container ${started.containerName}\n`);
      wireChild(started.child, live, { out, err, onExit: finish });
    } catch (e) {
      fail(e);
    }
  }, fail);
}
