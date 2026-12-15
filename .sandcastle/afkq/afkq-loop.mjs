import { strict as assert } from "node:assert";
import { classifyPath } from "../diffcovscope.mjs";
import { gitOut, revListWithSubjects } from "../afkgit.mjs";
import { imagePathsTouched } from "../humanonlymounts.mjs";
import { nextAction } from "./afkq-actions.mjs";
import { earlyAbsorbAction, earlyAbsorbSnapshot, settleEarlyAbsorb } from "./afkq-earlyabsorb.mjs";
import { STOP_FILE } from "./afkq-constants.mjs";
import { candidateRecord } from "./afkq-candidaterecord.mjs";
import { closeLandedTickets, landedVia } from "./afkq-closeticket.mjs";
import { probeRecord } from "./afkq-containerprobe.mjs";
import { baselinePhase, probePhase } from "./afkq-phases-baseline.mjs";
import { candidatePhase, computeInvocationFloor } from "./afkq-phases-candidate.mjs";
import { runAction } from "./afkq-runaction.mjs";
import { recordTitle, sessionStartGate } from "./afkq-labels.mjs";
import { clearOutboxFor } from "./afkq-session.mjs";
import { afkKnobs } from "./afkq-settings.mjs";
import { beginTicket, failOpen, settleSessionBanner } from "./afkq-banner.mjs";
import { clearSetupStatus } from "./afkq-setup.mjs";
import { crashRefusal } from "./afkq-summary.mjs";

const MAX_LOOP_PASSES = 1000;

export function queueBudgets({ maxTickets, maxMinutes, errOut, knobs = afkKnobs() }) {
  assert(errOut && typeof errOut.write === "function", `queueBudgets' errOut is ${typeof errOut}; pass the run's stderr writer`);
  assert(knobs !== null && typeof knobs === "object", `queueBudgets' knobs is ${typeof knobs}; the run hands it the record afkKnobs built from the environment, and a budget read off anything else is a budget nobody decided`);
  const tickets = maxTickets !== undefined ? { value: maxTickets, warning: null } : knobs.maxTickets;
  const minutes = maxMinutes !== undefined ? { value: maxMinutes, warning: null } : knobs.maxMinutes;
  for (const warning of [tickets.warning, minutes.warning]) if (warning) errOut.write(`${warning}\n`);
  const budgets = { tickets, minutes };
  assert(budgets.tickets && budgets.minutes, "queueBudgets resolved a budget without a tickets or minutes entry");
  return budgets;
}

export function humanOnlyMode({ humanOnly, errOut, knobs = afkKnobs() }) {
  assert(errOut && typeof errOut.write === "function", `humanOnlyMode' errOut is ${typeof errOut}; pass the run's stderr writer`);
  assert(knobs !== null && typeof knobs === "object", `humanOnlyMode' knobs is ${typeof knobs}; the run hands it the record afkKnobs built, and a mode read off anything else is a mode nobody decided`);
  const setting = humanOnly !== undefined ? { on: humanOnly === true, warning: null } : knobs.humanOnly;
  assert(typeof setting.on === "boolean", `humanOnlyMode resolved on=${JSON.stringify(setting.on)}; the setting must be a boolean`);
  if (setting.warning) errOut.write(`${setting.warning}\n`);
  return setting.on;
}

export function nightState({ startedAt, minutesValue, humanOnly = false }) {
  assert(!Number.isNaN(new Date(startedAt).getTime()), `nightState's startedAt is ${JSON.stringify(String(startedAt))}; pass the run's start time`);
  assert(minutesValue === null || minutesValue === undefined || typeof minutesValue === "number", `nightState's minutesValue is ${JSON.stringify(minutesValue)}; pass the deadline minutes or null`);
  return {
    startedAt: new Date(startedAt).toISOString(),
    deadlineMinutes: minutesValue,
    humanOnly,
    floor: null,
    baseline: null,
    probe: null,
    probeRecord: null,
    probeRepair: null,
    candidate: null,
    candidateRecord: null,
    sessions: { ticket: 0, absorb: 0, repair: 0 },
    watchdogs: [],
    p2Stop: null,
    landings: [],
    parkedTonight: [],
  };
}

function landedImagePaths({ root, night, preMergeHead, head, errOut }) {
  assert(typeof root === "string" && root !== "", `landedImagePaths' root is ${JSON.stringify(root)}; pass the repo root`);
  assert(errOut && typeof errOut.write === "function", `landedImagePaths' errOut is ${typeof errOut}; pass the run's stderr writer`);
  if (night.humanOnly === true || !preMergeHead || !head) return [];
  try {
    const names = gitOut(["diff", "--no-renames", "--name-only", "-z", `${preMergeHead}..${head}`], root);
    if (names === null) throw new Error("git diff failed");
    return imagePathsTouched({ tree: root, changed: names.split("\0").filter(Boolean) });
  } catch (e) {
    errOut.write(`AFK queue: the image paths this landing changed could not be listed (${e?.message ?? e}).\n`);
    return [];
  }
}

function landedWaivedShell({ root, night, preMergeHead, head }) {
  assert(typeof root === "string" && root !== "", `landedWaivedShell' root is ${JSON.stringify(root)}; pass the repo root`);
  assert(night && typeof night.humanOnly === "boolean", `landedWaivedShell' night.humanOnly is ${typeof night?.humanOnly}; nightState builds it as a boolean`);
  if (night.humanOnly === true || !preMergeHead || !head) return [];
  const names = gitOut(["diff", "--no-renames", "--name-only", "-z", `${preMergeHead}..${head}`], root);
  return (names ?? "").split("\0").filter((f) => f && classifyPath(f).kind === "shell");
}

export function landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets }) {
  assert(typeof ghFn === "function", `landingRecorder's gh is ${typeof ghFn}; pass the gh runner`);
  assert(state && state.runLanded instanceof Set, `landingRecorder's state.runLanded is ${typeof state?.runLanded}; loopState builds it as the Set the run tracks landings in`);
  return ({ preMergeHead, head, hostBranch, via, rebaseFrom }) => {
    const imagePaths = landedImagePaths({ root, night, preMergeHead, head, errOut });
    night.landings.push({
      head: head ? String(head).slice(0, 7) : null,
      via: landedVia(via, state.boundaryVia) ?? "ff",
      commits: preMergeHead && head ? revListWithSubjects(root, preMergeHead, head) : [],
      imagePaths,
      waivedShell: landedWaivedShell({ root, night, preMergeHead, head }),
    });
    return closeLandedTickets({ gh: ghFn, root, state, out, errOut, preMergeHead, head, hostBranch, via, rebaseFrom, deepMinTickets, imagePaths });
  };
}

export function boundarySyncArgs({ root, onLanded, errOut, state, gates }) {
  assert(typeof root === "string" && root !== "", `boundarySyncArgs' repoRoot is ${JSON.stringify(root)}; pass the repo root`);
  assert(typeof onLanded === "function", `boundarySyncArgs' onLanded is ${typeof onLanded}; pass the landing recorder`);
  assert(gates && typeof gates === "object" && !Array.isArray(gates), `boundarySyncArgs' gates is ${JSON.stringify(gates)}; the boundary reads the night's gate set off the one record runQueue built, and a missing record would forward every gate as absent`);
  return {
    repoRoot: root,
    ...(gates.gateStaging ? { gateStaging: true } : {}),
    onLanded,
    out: errOut,
    landedTickets: state.runLanded,
    ...(gates.suiteGate ? { suiteGate: gates.suiteGate } : {}),
    ...(gates.shapeGate ? { shapeGate: gates.shapeGate } : {}),
    ...(gates.deepGate ? { deepGate: gates.deepGate } : {}),
  };
}

export function deepMinTicketsOf(deepGate, deepDefaults) {
  assert(deepDefaults && Number.isFinite(deepDefaults.minTickets), `deepMinTicketsOf' deepDefaults.minTickets is ${deepDefaults?.minTickets}; defaultDeepGate builds it as a number`);
  const value = Number(deepGate?.minTickets) > 0 ? Number(deepGate.minTickets) : deepDefaults.minTickets;
  assert(Number.isFinite(value) && value >= 0, `deepMinTicketsOf resolved ${value}; the deep gate's minTickets must be a number`);
  return value;
}

export async function runLaunchPhases({ root, sandbox, hooks, gates, turn, state, summary, night, now, errOut, out, outboxDir, minutesValue, stop }) {
  assert(typeof root === "string" && root !== "", `runLaunchPhases' root is ${JSON.stringify(root)}; pass the repo root`);
  assert(typeof stop === "function", `runLaunchPhases' stop is ${typeof stop}; pass the run's exit funnel`);
  const baselineOutcome = await baselinePhase({ root, gates, ghFn: turn.ghFn, turn, state, summary, night, now, errOut, out, stop });
  if (baselineOutcome.stopped) return { stopped: true, exit: baselineOutcome.exit };
  const baseline = baselineOutcome.baseline;
  const probeOutcome = await probePhase({ root, sandbox, hooks, gates, baseline, night, now, errOut, out, outboxDir, state, summary, gh: turn.ghFn, turn, stop });
  if (probeOutcome.stopped) return { stopped: true, exit: probeOutcome.exit };
  const probe = probeOutcome.probe;
  const floor = computeInvocationFloor({ root, baseline, candidate: null, gates, landed: state.runLanded, staged: state.staged });
  night.floor = floor;
  const computeFloor = (candidate) => {
    assert(candidate === null || candidate === undefined || typeof candidate === "object", `computeFloor's candidate is ${typeof candidate}; the landing candidate or null`);
    const result = computeInvocationFloor({ root, baseline, candidate, gates, landed: state.runLanded, staged: state.staged });
    assert(Number.isFinite(result.secs), `computeFloor resolved ${result?.secs}; the invocation floor carries finite secs`);
    return result;
  };
  const candidateOutcome = await candidatePhase({
    root,
    sandbox,
    hooks,
    gates,
    baseline,
    probe,
    turn,
    state,
    night,
    now,
    errOut,
    out,
    outboxDir,
    minutesValue,
    startedAt: state.startedAt,
    initialFloor: floor,
    computeFloor,
    stop,
  });
  if (candidateOutcome.stopped) return { stopped: true, exit: candidateOutcome.exit };
  return { stopped: false, floor: candidateOutcome.floor };
}

export function stopPiece(stopKind, floor) {
  assert(stopKind === null || stopKind === undefined || typeof stopKind === "string", `stopPiece's stopKind is ${JSON.stringify(stopKind)}; nextAction names the stop kind or passes null`);
  if (stopKind === "floor") {
    assert(floor && Number.isFinite(floor.secs), `stopPiece got floor ${JSON.stringify(floor)} for a floor stop; the boundary floor carries secs`);
    return `not started — the boundary floor (${floor.secs}s) holds the rest of the budget`;
  }
  if (stopKind === "deadline") return "not started — the AFK_MAX_MINUTES budget expired";
  if (stopKind === "stopfile") return `not started — the stop file (${STOP_FILE}) asked the run to stop`;
  return null;
}

function prepareSession({ action, state, root, errOut, outboxDir }) {
  assert(action && typeof action.mode === "string", `prepareSession's action.mode is ${action?.mode}; nextAction names the mode`);
  assert(typeof outboxDir === "string" && outboxDir !== "", `prepareSession's outboxDir is ${JSON.stringify(outboxDir)}; the run creates it before the loop`);
  if (action.mode === "ticket" && state.retryAttempts === 0) recordTitle({ root, issue: action.pick.issue, errOut });
  clearOutboxFor(action, outboxDir);
  clearSetupStatus(outboxDir);
}

function announceTicket({ action, state, errOut, turn }) {
  const { issue } = action.pick;
  assert(issue && typeof issue.number === "number", `announceTicket's picked issue is ${JSON.stringify(issue)}; nextAction's ticket pick carries the issue`);
  assert(state && turn && typeof turn.sessionRetries === "number", `announceTicket's state/turn are ${typeof state}/${typeof turn}; the run builds both`);
  beginTicket({ state, errOut, n: issue.number, title: issue.title, attempt: state.retryAttempts + 1, attempts: turn.sessionRetries + 1 });
}

async function runLoopSession({ action, state, summary, turn, floor, now, ghFn, root, errOut, outboxDir, stop }) {
  assert(typeof stop === "function", `runLoopSession's stop is ${typeof stop}; pass the run's exit funnel`);
  assert(state && summary && turn, `runLoopSession got state=${typeof state}, summary=${typeof summary}, turn=${typeof turn}; the run builds all three`);
  if (await sessionStartGate({ action, state, ghFn, errOut })) return null;
  prepareSession({ action, state, root, errOut, outboxDir });
  const snapshot = action.early ? earlyAbsorbSnapshot(state, summary, root) : null;
  const before = { failed: summary.failed, skipped: summary.skipped };
  const ran = await runAction({ action, state, summary, turn, floor, now });
  settleSessionBanner({ state, summary, before, action, outcome: ran, errOut });
  const outcome = snapshot ? settleEarlyAbsorb({ outcome: ran, snapshot, state, summary, errOut }) : ran;
  if (outcome.next === "stop") return stop(outcome.stopReason, outcome.exitCode);
  return null;
}

export async function ticketLoop({ state, summary, turn, tickets, minutes, floor, night, now, ghFn, root, errOut, stop, outboxDir, maxPasses = MAX_LOOP_PASSES }) {
  assert(maxPasses > 0, `ticketLoop's maxPasses is ${JSON.stringify(maxPasses)}; the safety bound must be positive`);
  assert([state, summary, turn, night].every(Boolean), `ticketLoop is missing a run-built argument: state=${typeof state}, summary=${typeof summary}, turn=${typeof turn}, night=${typeof night}`);
  const beforePick = () => {
    assert(state && typeof root === "string" && root !== "", `beforePick runs against state=${typeof state} and root=${JSON.stringify(root)}; ticketLoop's caller builds both`);
    const action = earlyAbsorbAction({ state, root, errOut });
    assert(action === null || action === undefined || typeof action.mode === "string", `beforePick's early absorb answered ${action?.mode}; it names an action or passes null`);
    return action;
  };
  for (let pass = 1; pass <= maxPasses; pass++) {
    const action = await nextAction({ state, maxTickets: tickets.value, maxMinutes: minutes.value, floor, now, gh: ghFn, root, errOut, summary, beforePick, humanOnly: night.humanOnly });
    if (action.mode === "stop") {
      night.p2Stop = stopPiece(action.stopKind, floor);
      return stop(action.stopReason, action.exitCode, action.stopKind ?? null);
    }
    if (action.mode === "ticket") announceTicket({ action, state, errOut, turn });
    const outcome = await runLoopSession({ action, state, summary, turn, floor, now, ghFn, root, errOut, outboxDir, stop });
    if (outcome !== null) return outcome;
  }
  return stop(`the queue loop ran ${maxPasses} passes without a stop action — the safety bound fired`, 1);
}

export async function guardedTicketLoop(args) {
  try {
    assert(args && args.state && args.errOut, `guardedTicketLoop got args.state=${typeof args?.state}, args.errOut=${typeof args?.errOut}; ticketLoop's caller builds both`);
    assert(typeof args.stop === "function", `guardedTicketLoop's stop is ${typeof args.stop}; pass the run's exit funnel`);
    return await ticketLoop(args);
  } catch (e) {
    args.errOut.write(`AFK queue: the loop crashed — ${e?.stack ?? e?.message ?? e}\n`);
    failOpen({ state: args.state, errOut: args.errOut, detail: `the queue loop crashed (${e?.message ?? e})` });
    args.state.lastRefusal = crashRefusal(`loop crashed: ${e?.message ?? e}`);
    args.summary.failed++;
    return args.stop("queue loop crashed", 1);
  }
}
