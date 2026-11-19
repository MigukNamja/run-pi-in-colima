import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultDeepGate, gateStagingFromEnv } from "./afksync.mjs";
import { bugForStrand, findOpenMergeBlockedBugs } from "./afkbugbody.mjs";
import { fileOrUpdateMergeBlockedBug } from "./afkmergebug.mjs";
import { unlandedParked } from "./afkparked.mjs";
import { landParkedReporting, reconcileParkedStartup } from "./afkparkflow.mjs";
import { stopFilePresent } from "./afkq-actions.mjs";
import { STOP_FILE } from "./afkq-constants.mjs";
import { exitFunnel } from "./afkq-exit.mjs";
import { makeGh } from "./afkq-gh.mjs";
import { installExitFlush } from "./afkq-banner.mjs";
import { boundarySyncArgs, deepMinTicketsOf, guardedTicketLoop, humanOnlyMode, landingRecorder, nightState, queueBudgets, runLaunchPhases } from "./afkq-loop.mjs";
import { humanOnlyLine } from "./afkq-settings.mjs";
import { SESSION_RULES, templateBody } from "./afkq-prompt.mjs";
import { SETUP_TIMEOUT_MS, landedIssueNumbers } from "./afkq-setup.mjs";
import { startupReconcile } from "./afkq-startup.mjs";
import { runAction } from "./afkq-runaction.mjs";
import { loopState, parseNonNegative } from "./afkq-summary.mjs";
export { CANDIDATE_BUDGET_CAP } from "./afkq-landingcandidate.mjs";
export { P3_WORST_CASE_RUNS, P4_WORST_CASE_RUNS, boundaryFloorSecs } from "./afkq-settings.mjs";
export { landedIssueNumbers, stagingStranded } from "./afkq-setup.mjs";
export { pickNext } from "./afkq-close.mjs";
export { buildTicketPrompt, buildAbsorbPrompt, buildRepairPrompt } from "./afkq-prompt.mjs";
export { hostOnlyRefusal } from "./afkq-summary.mjs";
export { defaultBaselineGate, parseBaselineOutput } from "./afkq-baselineparse.mjs";
export { buildMainRedRepairPrompt } from "./afkq-mainred.mjs";
export { buildProbeRedRepairPrompt } from "./afkq-probered-evidence.mjs";
export { defaultProbeGate } from "./afkq-declaredred.mjs";
export { parseWaivers, probeHostWaiverRefusals } from "./afkq-waivers.mjs";
export { probeDifferential, probeVerdict } from "./afkq-probeverdict.mjs";
export { selectLandingCandidate, candidateDifferential } from "./afkq-candidateselect.mjs";

const DEFAULT_SESSION_RETRIES = 2;

const DEFAULT_RETRY_BACKOFF_MS = 2000;

const sandboxSetupHooks = {
  sandbox: {
    onSandboxReady: [
      {
        command: "bash afk-run/src/sandbox-setup.sh || true",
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
  installExitFlush({ state, errOut });
  mkdirSync(outboxDir, { recursive: true });
  const night = nightState({ startedAt: state.startedAt, minutesValue: minutes.value, humanOnly: lockOn });
  let exitTurn = null;
  const runAbsorb = () => (exitTurn ? runAction({ action: { mode: "absorb", pick: null, repairBug: null }, state, summary, turn: exitTurn, now }) : Promise.reject(new Error("the session turn was not built")));
  const stop = (stopReason, exitCode, stopKind = null) =>
    exitFunnel({ stopReason, exitCode, stopKind, gh: ghFn, root, state, summary, out, errOut, night, now, syncArgs, runAbsorb });
  const deepDefaults = defaultDeepGate(process.env);
  const deepMinTickets = deepMinTicketsOf(deepGate, deepDefaults);
  const onLanded = landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets });
  const syncArgs = boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate, gateStaging });

  for (const n of landedIssueNumbers(root)) state.landed.add(n);
  await reconcileParkedStartup({ gh: ghFn, root, file: fileOrUpdateMergeBlockedBug, errOut });
  for (const p of unlandedParked(root)) state.tried.add(p.ticket);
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
  const root = resolve(repoRoot);
  const ghFn = gh ?? makeGh({ repoRoot: root });
  const state = loopState(Date.now());
  const night = nightState({ startedAt: state.startedAt, minutesValue: 0, humanOnly: humanOnlyMode({ humanOnly: undefined, errOut }) });
  const deepMinTickets = deepMinTicketsOf(deepGate, defaultDeepGate(process.env));
  const onLanded = landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets });
  const syncArgs = boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate });
  return await landParkedReporting({ gh: ghFn, root, ticket, syncArgs, findBugs: findOpenMergeBlockedBugs, bugFor: bugForStrand });
}
