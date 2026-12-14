import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultDeepGate, gateStagingFromEnv } from "./afksync.mjs";
import { bugForStrand, findOpenMergeBlockedBugs } from "./afkbugbody.mjs";
import { fileOrUpdateMergeBlockedBug } from "./afkmergebug.mjs";
import { unlandedParked } from "./afkparked-lib.mjs";
import { landParkedReporting, reconcileParkedStartup } from "./afkparkflow.mjs";
import { stopFilePresent } from "./afkq/afkq-actions.mjs";
import { STOP_FILE } from "./afkq/afkq-constants.mjs";
import { exitFunnel } from "./afkq/afkq-exit.mjs";
import { makeGh } from "./afkq/afkq-gh.mjs";
import { installExitFlush } from "./afkq/afkq-banner.mjs";
import { boundarySyncArgs, deepMinTicketsOf, guardedTicketLoop, humanOnlyMode, landingRecorder, nightState, queueBudgets, runLaunchPhases } from "./afkq/afkq-loop.mjs";
import { humanOnlyLine } from "./afkq/afkq-settings.mjs";
import { SESSION_RULES, templateBody } from "./afkq/afkq-prompt.mjs";
import { SETUP_TIMEOUT_MS, landedIssueNumbers } from "./afkq/afkq-setup.mjs";
import { startupReconcile } from "./afkq/afkq-startup.mjs";
import { runAction } from "./afkq/afkq-runaction.mjs";
import { loopState, parseNonNegative } from "./afkq/afkq-summary.mjs";
export { CANDIDATE_BUDGET_CAP } from "./afkq/afkq-landingcandidate.mjs";
export { P3_WORST_CASE_RUNS, P4_WORST_CASE_RUNS, boundaryFloorSecs } from "./afkq/afkq-settings.mjs";
export { landedIssueNumbers, stagingStranded } from "./afkq/afkq-setup.mjs";
export { pickNext } from "./afkq/afkq-close.mjs";
export { buildTicketPrompt, buildAbsorbPrompt, buildRepairPrompt } from "./afkq/afkq-prompt.mjs";
export { hostOnlyRefusal } from "./afkq/afkq-summary.mjs";
export { defaultBaselineGate, parseBaselineOutput } from "./afkq/afkq-baselineparse.mjs";
export { buildMainRedRepairPrompt } from "./afkq/afkq-mainred.mjs";
export { buildProbeRedRepairPrompt } from "./afkq/afkq-probered-evidence.mjs";
export { defaultProbeGate } from "./afkq/afkq-declaredred.mjs";
export { parseWaivers, probeHostWaiverRefusals } from "./afkq/afkq-waivers.mjs";
export { probeDifferential, probeVerdict } from "./afkq/afkq-probeverdict.mjs";
export { selectLandingCandidate, candidateDifferential } from "./afkq/afkq-candidateselect.mjs";

const DEFAULT_SESSION_RETRIES = 2;

const DEFAULT_RETRY_BACKOFF_MS = 2000;

const sandboxSetupHooks = {
  sandbox: {
    onSandboxReady: [
      {
        command: "bash afk-run/src/sandbox-setup.sh",
        timeoutMs: SETUP_TIMEOUT_MS,
      },
    ],
  },
};

const FALLBACK_BODY = [
  "# AFK run",
  "",
  "Work the ticket in the context block above, then move to the next session the launcher hands you (one ticket per session).",
  "",
  SESSION_RULES,
].join("\n");

export async function runQueue({
  repoRoot = resolve(import.meta.dirname, ".."),
  run,
  agent,
  sandbox,
  maxIterations = 10,
  ghToken = "",
  env = {},
  hooks = sandboxSetupHooks,
  gh = null,
  ghBin = "gh",
  maxTickets = undefined,
  maxMinutes = undefined,
  humanOnly = undefined,
  now = () => Date.now(),
  sessionRetries = parseNonNegative(process.env.AFK_SESSION_RETRIES, DEFAULT_SESSION_RETRIES),
  retryBackoffMs = parseNonNegative(process.env.AFK_RETRY_BACKOFF_MS, DEFAULT_RETRY_BACKOFF_MS),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  outboxDir = join(resolve(repoRoot), ".sandcastle", "outbox"),
  promptFileFallback = FALLBACK_BODY,
  suiteGate = null,
  shapeGate = null,
  deepGate = null,
  gateStaging = gateStagingFromEnv(process.env),
  baselineGate = null,
  probeGate = null,
  probeSandbox = null,
  out = process.stdout,
  errOut = process.stderr,
} = {}) {
  assert(typeof errOut?.write === "function", `runQueue reports the stop file and every boundary to ${typeof errOut?.write}, and the launcher prints nothing but what this sink is handed`);
  const root = resolve(repoRoot);
  assert(Number.isInteger(maxIterations) && maxIterations >= 1, `runQueue' maxIterations is ${JSON.stringify(maxIterations)}; it bounds the night's passes and must be a whole number at least 1`);
  assert(maxTickets === undefined || (Number.isInteger(maxTickets) && maxTickets >= 0), `runQueue' maxTickets is ${JSON.stringify(maxTickets)}; it budgets the night's tickets and must be a whole number at least 0, or stay unset`);
  const stopFileRefusal = refuseStopFile(root, errOut);
  if (stopFileRefusal) return stopFileRefusal;
  const ghFn = gh ?? makeGh({ ghToken, repoRoot: root, ghBin });
  const summary = { landed: 0, skipped: 0, absorbed: 0, failed: 0 };
  const { tickets, minutes } = queueBudgets({ maxTickets, maxMinutes, errOut });
  const lockOn = humanOnlyMode({ humanOnly, errOut });
  errOut.write(`AFK queue: ${humanOnlyLine(lockOn)}\n`);
  const state = loopState(now());
  assert(Number.isFinite(state.startedAt), `runQueue ages the night off ${JSON.stringify(state.startedAt)}, and the outbox records and the nightly report both compute elapsed time from that instant`);
  installExitFlush({ state, errOut });
  mkdirSync(outboxDir, { recursive: true });
  const night = nightState({ startedAt: state.startedAt, minutesValue: minutes.value, humanOnly: lockOn });
  const deepDefaults = defaultDeepGate(process.env);
  const deepMinTickets = deepMinTicketsOf(deepGate, deepDefaults);
  const onLanded = landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets });
  const syncArgs = boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate, gateStaging });
  const funnel = stopFunnel({ ghFn, root, state, summary, out, errOut, night, now, syncArgs });
  const { stop } = funnel;

  const startupStop = await earlyStopAtLaunch({ ghFn, root, state, summary, errOut, syncArgs });
  if (startupStop) return stop(startupStop.stopReason, startupStop.exitCode);

  const promptTemplate = templateBody(root, promptFileFallback);
  const turn = { run, agent, sandbox, maxIterations, env, hooks, out, errOut, ghFn, outboxDir, root, promptTemplate, syncArgs, sessionRetries, retryBackoffMs, sleep, night };
  funnel.turn = turn;

  return await runPhasesThenLoop({ root, sandbox, hooks, probeGate, probeSandbox, suiteGate, shapeGate, deepGate, deepDefaults, baselineGate, turn, state, summary, night, now, errOut, out, outboxDir, minutes, stop, tickets, ghFn });
}

function refuseStopFile(root, errOut) {
  assert(typeof root === "string" && root !== "", `refuseStopFile looks for ${STOP_FILE} under ${JSON.stringify(root)}, and a launch without a resolved root would refuse on the wrong tree`);
  assert(typeof errOut?.write === "function", `refuseStopFile reports the stop-file refusal to ${typeof errOut?.write}, and the launcher prints nothing but what this sink is handed`);
  if (!stopFilePresent(root)) return null;
  errOut.write(`AFK run refused: ${STOP_FILE} exists — remove it (rm ${STOP_FILE}) to start\n`);
  return { exitCode: 1, summary: { landed: 0, skipped: 0, absorbed: 0, failed: 0 }, stopReason: "stop file present at launch" };
}

function stopFunnel({ ghFn, root, state, summary, out, errOut, night, now, syncArgs }) {
  assert(errOut && typeof errOut.write === "function", `stopFunnel' errOut is ${typeof errOut}; the funnel writes the night's stop reason to it`);
  assert(out && typeof out.write === "function", `stopFunnel' out is ${typeof out}; the funnel writes its summary to it`);
  const funnel = { turn: null };
  funnel.runAbsorb = () => {
    const turn = funnel.turn;
    assert(Number.isInteger(summary.absorbed), `runAbsorb spends an exit absorb session and counts it in the night's summary, which reads ${JSON.stringify(summary.absorbed)} absorbs so far, and a counter that is not a number reports a night that absorbed nothing`);
    assert(summary.absorbed >= 0, `runAbsorb charges the night's summary ${JSON.stringify(summary.absorbed)} absorbs, and a negative count is a summary no night wrote`);
    assert(turn, "the funnel absorbed before the queue built its session turn; a stop can only absorb once the turn exists");
    const promptTemplate = turn.promptTemplate;
    assert(typeof promptTemplate === "string" && promptTemplate.length > 0, `the funnel's turn carries a promptTemplate of ${JSON.stringify(promptTemplate)}; the absorb session runs on it`);
    return runAction({ action: { mode: "absorb", pick: null, repairBug: null }, state, summary, turn, now });
  };
  funnel.stop = (stopReason, exitCode, stopKind = null) => {
    assert(Number.isInteger(summary.landed) && Number.isInteger(summary.failed), `stop reports ${summary.landed} landed and ${summary.failed} failed, and the exit funnel writes those counts into the night's outbox record`);
    assert(stopReason, `the funnel was stopped without a reason: ${JSON.stringify(stopReason)}; the night report names why it ended`);
    assert(Number.isInteger(exitCode), `the funnel's exitCode is ${JSON.stringify(exitCode)}; it exits the process with it, so it must be a whole number`);
    return exitFunnel({ stopReason, exitCode, stopKind, gh: ghFn, root, state, summary, out, errOut, night, now, syncArgs, runAbsorb: funnel.runAbsorb });
  };
  return funnel;
}

async function runPhasesThenLoop({ root, sandbox, hooks, probeGate, probeSandbox, suiteGate, shapeGate, deepGate, deepDefaults, baselineGate, turn, state, summary, night, now, errOut, out, outboxDir, minutes, stop, tickets, ghFn }) {
  assert(errOut && typeof errOut.write === "function", `runPhasesThenLoop' errOut is ${typeof errOut}; the launch phases and the ticket loop both report refusals to it`);
  assert(Number.isInteger(minutes?.value) && minutes.value >= 0, `runPhasesThenLoop' minutes budget is ${JSON.stringify(minutes?.value)}; the night's wall clock is spent against it`);
  const launch = await runLaunchPhases({ root, sandbox, hooks, probeGate, probeSandbox, suiteGate, shapeGate, deepGate, deepDefaults, baselineGate, turn, state, summary, night, now, errOut, out, outboxDir, minutesValue: minutes.value, stop });
  assert(!launch.stopped || launch.exit, "runLaunchPhases reported a stop without the exit it stopped with; the loop would carry on past a refused night");
  if (launch.stopped) return launch.exit;
  const floor = launch.floor;
  assert(Number.isInteger(floor?.secs) && floor.secs >= 0, `runLaunchPhases set a floor of ${JSON.stringify(floor)}; the ticket loop spends the night's wall clock against its secs`);
  return await guardedTicketLoop({ state, summary, turn, tickets, minutes, floor, night, now, ghFn, root, errOut, stop, outboxDir });
}

async function earlyStopAtLaunch({ ghFn, root, state, summary, errOut, syncArgs }) {
  assert(errOut && typeof errOut.write === "function", `earlyStopAtLaunch' errOut is ${typeof errOut}; every reconciliation step writes what it refused to it`);
  assert(existsSync(join(root, ".git")), `earlyStopAtLaunch reconciles ${root}, which carries no .git; the parked and landed lists come from this repository`);
  for (const n of landedIssueNumbers(root)) state.landed.add(n);
  await reconcileParkedStartup({ gh: ghFn, root, file: fileOrUpdateMergeBlockedBug, errOut });
  for (const p of unlandedParked(root)) for (const n of [p.ticket, ...p.tickets]) state.tried.add(n);
  await startupReconcile({ gh: ghFn, root, syncArgs, state, summary, errOut });
  return state.startupStop;
}

export async function landParkedBranch({ repoRoot, ticket, gh = null, out = process.stdout, errOut = process.stderr, suiteGate = null, shapeGate = null, deepGate = null }) {
  assert(typeof repoRoot === "string" && repoRoot.length > 0, `landParkedBranch lands the parked ref inside ${JSON.stringify(repoRoot)}, and an empty root syncs and deletes whichever tree the process happens to sit in`);
  assert(Number.isInteger(ticket) && ticket > 0, `landParkedBranch lands afk/parked/${JSON.stringify(ticket)} and nothing else, and a ticket that is not an issue number names a ref that no park ever created`);
  const root = resolve(repoRoot);
  assert(existsSync(join(root, ".git")), `landParkedBranch landed into ${root}, which carries no .git; the parked branch needs a repository to land into`);
  const ghFn = gh ?? makeGh({ repoRoot: root });
  const state = loopState(Date.now());
  const night = nightState({ startedAt: state.startedAt, minutesValue: 0, humanOnly: humanOnlyMode({ humanOnly: undefined, errOut }) });
  const deepMinTickets = deepMinTicketsOf(deepGate, defaultDeepGate(process.env));
  const onLanded = landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets });
  const syncArgs = boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate });
  return await landParkedReporting({ gh: ghFn, root, ticket, syncArgs, findBugs: findOpenMergeBlockedBugs, bugFor: bugForStrand });
}
