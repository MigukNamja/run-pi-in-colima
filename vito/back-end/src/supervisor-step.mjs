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

function placeFor(runsDir, record) {
  const source = record.request?.resumeOf;
  const resume = Boolean(source) && existsSync(join(runsDir, source, "clone", ".git"));
  const place = resume ? source : record.id;
  return { resume, cloneDir: join(runsDir, place, "clone"), sessionDir: join(runsDir, place, "session") };
}

async function prepareClone({ repoRoot, record, cloneDir, deps }) {
  const base = record.baseCommit ?? record.request?.base ?? "HEAD";
  await (deps.createClone ?? createRunClone)({ repoRoot, dest: cloneDir });
  await (deps.createBranch ?? ((dir, b, from) => runGit(["checkout", "-b", b, from], dir)))(cloneDir, record.branch, base);
}

function wireChat(handle, { resume, task }) {
  if (!resume) handle.chat.send({ type: "prompt", message: task });
  handle.child.stdout?.on("data", () => handle.chat.state.settled && handle.chat.close());
}

function startOptions(o, record, place, gateway) {
  return {
    runId: record.id, issue: record.request?.issue ?? null, image: o.image ?? DEFAULT_STEP_IMAGE, repoRoot: o.repoRoot,
    cloneDir: place.cloneDir, sessionDir: place.sessionDir, modelsJson: o.modelsJson, storeDir: o.storeDir,
    uid: o.uid ?? process.getuid?.() ?? 0, gid: o.gid ?? process.getgid?.() ?? 0, gateway,
    model: record.model ?? undefined, resume: place.resume, steerFile: join(o.runsDir, record.id, "steer.ndjson"), steerPollMs: o.steerPollMs,
  };
}

function gatewayGetter(gateway) {
  let promise = null;
  return { get: () => gateway ?? (promise ??= startGateway({ handlers: {} })), stop: async () => (await promise)?.stop() };
}

function dockerRm(deps, runId) {
  const run = deps.runDocker ?? ((a) => spawn("docker", a, { stdio: "ignore" }));
  return run(["rm", "-f", stepContainerName(runId)]);
}

export function createStepLauncher(o) {
  const deps = o.deps ?? {};
  const gw = gatewayGetter(o.gateway);
  const launcher = async (record) => {
    const place = placeFor(o.runsDir, record);
    if (!place.resume) await prepareClone({ repoRoot: o.repoRoot, record, cloneDir: place.cloneDir, deps });
    const gateway = await gw.get();
    if (!gateway) throw new Error("the agent gateway could not start");
    const handle = await (deps.start ?? startStepRunner)(startOptions(o, record, place, gateway), deps.runner);
    wireChat(handle, { resume: place.resume, task: record.task });
    return { ...handle, fetchBranch: deps.fetchBranch, clonePath: place.cloneDir, resumed: place.resume };
  };
  launcher.cleanup = (runId) => dockerRm(deps, runId);
  launcher.dispose = gw.stop;
  return launcher;
}

export function stepLauncherFor(config) {
  if (!config.stepRunner) return null;
  return createStepLauncher({ repoRoot: config.repoRoot, runsDir: config.runsDir, modelsJson: config.modelsStorePath, image: config.stepImage });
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
