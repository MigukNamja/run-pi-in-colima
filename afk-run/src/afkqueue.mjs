import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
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
  if (stopFilePresent(root)) {
    errOut.write(`AFK run refused: ${STOP_FILE} exists — remove it (rm ${STOP_FILE}) to start\n`);
    return { exitCode: 1, summary: { landed: 0, skipped: 0, absorbed: 0, failed: 0 }, stopReason: "stop file present at launch" };
  }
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
  let exitTurn = null;
  const runAbsorb = () => {
    assert(Number.isInteger(summary.absorbed), `runAbsorb spends an exit absorb session and counts it in the night's summary, which reads ${JSON.stringify(summary.absorbed)} absorbs so far, and a counter that is not a number reports a night that absorbed nothing`);
    assert(summary.absorbed >= 0, `runAbsorb charges the night's summary ${JSON.stringify(summary.absorbed)} absorbs, and a negative count is a summary no night wrote`);
    return exitTurn ? runAction({ action: { mode: "absorb", pick: null, repairBug: null }, state, summary, turn: exitTurn, now }) : Promise.reject(new Error("the session turn was not built"));
  };
  const stop = (stopReason, exitCode, stopKind = null) => {
    assert(Number.isInteger(exitCode), `stop ends the night on exit code ${JSON.stringify(exitCode)}, and the launcher hands it straight to process.exit, where a non-integer reads as success`);
    assert(Number.isInteger(summary.landed) && Number.isInteger(summary.failed), `stop reports ${summary.landed} landed and ${summary.failed} failed, and the exit funnel writes those counts into the night's outbox record`);
    return exitFunnel({ stopReason, exitCode, stopKind, gh: ghFn, root, state, summary, out, errOut, night, now, syncArgs, runAbsorb });
  };
  const deepDefaults = defaultDeepGate(process.env);
  const deepMinTickets = deepMinTicketsOf(deepGate, deepDefaults);
  const onLanded = landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets });
  const syncArgs = boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate, gateStaging });

  for (const n of landedIssueNumbers(root)) state.landed.add(n);
  await reconcileParkedStartup({ gh: ghFn, root, file: fileOrUpdateMergeBlockedBug, errOut });
  for (const p of unlandedParked(root)) for (const n of [p.ticket, ...p.tickets]) state.tried.add(n);
  await startupReconcile({ gh: ghFn, root, syncArgs, state, summary, errOut });
  if (state.startupStop) return stop(state.startupStop.stopReason, state.startupStop.exitCode);

  const promptTemplate = templateBody(root, promptFileFallback);
  const turn = { run, agent, sandbox, maxIterations, env, hooks, out, errOut, ghFn, outboxDir, root, promptTemplate, syncArgs, sessionRetries, retryBackoffMs, sleep, night };
  exitTurn = turn;

  const launch = await runLaunchPhases({
    root,
    sandbox,
    hooks,
    probeGate,
    probeSandbox,
    suiteGate,
    shapeGate,
    deepGate,
    deepDefaults,
    baselineGate,
    turn,
    state,
    summary,
    night,
    now,
    errOut,
    out,
    outboxDir,
    minutesValue: minutes.value,
    stop,
  });
  if (launch.stopped) return launch.exit;
  return await guardedTicketLoop({ state, summary, turn, tickets, minutes, floor: launch.floor, night, now, ghFn, root, errOut, stop, outboxDir });
}

export async function landParkedBranch({ repoRoot, ticket, gh = null, out = process.stdout, errOut = process.stderr, suiteGate = null, shapeGate = null, deepGate = null }) {
  assert(typeof repoRoot === "string" && repoRoot.length > 0, `landParkedBranch lands the parked ref inside ${JSON.stringify(repoRoot)}, and an empty root syncs and deletes whichever tree the process happens to sit in`);
  assert(Number.isInteger(ticket) && ticket > 0, `landParkedBranch lands afk/parked/${JSON.stringify(ticket)} and nothing else, and a ticket that is not an issue number names a ref that no park ever created`);
  const root = resolve(repoRoot);
  const ghFn = gh ?? makeGh({ repoRoot: root });
  const state = loopState(Date.now());
  const night = nightState({ startedAt: state.startedAt, minutesValue: 0, humanOnly: humanOnlyMode({ humanOnly: undefined, errOut }) });
  const deepMinTickets = deepMinTicketsOf(deepGate, defaultDeepGate(process.env));
  const onLanded = landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets });
  const syncArgs = boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate });
  return await landParkedReporting({ gh: ghFn, root, ticket, syncArgs, findBugs: findOpenMergeBlockedBugs, bugFor: bugForStrand });
}
