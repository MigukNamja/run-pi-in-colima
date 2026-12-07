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
import { humanOnlySetting, maxMinutesSetting, maxTicketsSetting } from "./afkq-settings.mjs";
import { beginTicket, failOpen, settleSessionBanner } from "./afkq-banner.mjs";
import { clearSetupStatus } from "./afkq-setup.mjs";
import { crashRefusal } from "./afkq-summary.mjs";

export function queueBudgets({ maxTickets, maxMinutes, errOut }) {
  const tickets = maxTickets !== undefined ? { value: maxTickets, warning: null } : maxTicketsSetting(process.env.AFK_MAX_TICKETS);
  const minutes = maxMinutes !== undefined ? { value: maxMinutes, warning: null } : maxMinutesSetting(process.env.AFK_MAX_MINUTES);
  for (const warning of [tickets.warning, minutes.warning]) if (warning) errOut.write(`${warning}\n`);
  return { tickets, minutes };
}

export function humanOnlyMode({ humanOnly, errOut }) {
  const setting = humanOnly !== undefined ? { on: humanOnly === true, warning: null } : humanOnlySetting(process.env.AFK_HUMAN_ONLY);
  if (setting.warning) errOut.write(`${setting.warning}\n`);
  return setting.on;
}

export function nightState({ startedAt, minutesValue, humanOnly = false }) {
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
  if (night.humanOnly === true || !preMergeHead || !head) return [];
  const names = gitOut(["diff", "--no-renames", "--name-only", "-z", `${preMergeHead}..${head}`], root);
  return (names ?? "").split("\0").filter((f) => f && classifyPath(f).kind === "shell");
}

export function landingRecorder({ root, ghFn, state, out, errOut, night, deepMinTickets }) {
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

export function boundarySyncArgs({ root, onLanded, errOut, state, suiteGate, shapeGate, deepGate, gateStaging = false }) {
  return {
    repoRoot: root,
    ...(gateStaging ? { gateStaging: true } : {}),
    onLanded,
    out: errOut,
    landedTickets: state.runLanded,
    ...(suiteGate ? { suiteGate } : {}),
    ...(shapeGate ? { shapeGate } : {}),
    ...(deepGate ? { deepGate } : {}),
  };
}

export function deepMinTicketsOf(deepGate, deepDefaults) {
  return Number(deepGate?.minTickets) > 0 ? Number(deepGate.minTickets) : deepDefaults.minTickets;
}

export async function runLaunchPhases({ root, sandbox, hooks, probeGate, probeSandbox, suiteGate, shapeGate, deepGate, deepDefaults, baselineGate, turn, state, summary, night, now, errOut, out, outboxDir, minutesValue, stop }) {
  const baselineOutcome = await baselinePhase({ root, baselineGate, ghFn: turn.ghFn, turn, state, summary, night, now, errOut, out, stop });
  if (baselineOutcome.stopped) return { stopped: true, exit: baselineOutcome.exit };
  const baseline = baselineOutcome.baseline;
  const probeOutcome = await probePhase({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh: turn.ghFn, turn, stop });
  if (probeOutcome.stopped) return { stopped: true, exit: probeOutcome.exit };
  const probe = probeOutcome.probe;
  const floor = computeInvocationFloor({ root, baseline, candidate: null, suiteGate, shapeGate, deepGate, deepDefaults, landed: state.runLanded, staged: state.staged });
  night.floor = floor;
  const candidateOutcome = await candidatePhase({
    root,
    sandbox,
    hooks,
    probeGate,
    probeSandbox,
    suiteGate,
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
    computeFloor: (candidate) => computeInvocationFloor({ root, baseline, candidate, suiteGate, shapeGate, deepGate, deepDefaults, landed: state.runLanded, staged: state.staged }),
    stop,
  });
  if (candidateOutcome.stopped) return { stopped: true, exit: candidateOutcome.exit };
  return { stopped: false, floor: candidateOutcome.floor };
}

export function stopPiece(stopKind, floor) {
  if (stopKind === "floor") return `not started — the boundary floor (${floor.secs}s) holds the rest of the budget`;
  if (stopKind === "deadline") return "not started — the AFK_MAX_MINUTES budget expired";
  if (stopKind === "stopfile") return `not started — the stop file (${STOP_FILE}) asked the run to stop`;
  return null;
}

function prepareSession({ action, state, root, errOut, outboxDir }) {
  if (action.mode === "ticket" && state.retryAttempts === 0) recordTitle({ root, issue: action.pick.issue, errOut });
  clearOutboxFor(action, outboxDir);
  clearSetupStatus(outboxDir);
}

export async function ticketLoop({ state, summary, turn, tickets, minutes, floor, night, now, ghFn, root, errOut, stop, outboxDir }) {
  while (true) {
    const action = await nextAction({ state, maxTickets: tickets.value, maxMinutes: minutes.value, floor, now, gh: ghFn, root, errOut, summary, beforePick: () => earlyAbsorbAction({ state, root, errOut }) });
    if (action.mode === "stop") {
      night.p2Stop = stopPiece(action.stopKind, floor);
      return stop(action.stopReason, action.exitCode, action.stopKind ?? null);
    }
    if (action.mode === "ticket") beginTicket({ state, errOut, n: action.pick.issue.number, title: action.pick.issue.title, attempt: state.retryAttempts + 1, attempts: turn.sessionRetries + 1 });
    if (await sessionStartGate({ action, state, ghFn, errOut })) continue;
    prepareSession({ action, state, root, errOut, outboxDir });
    const snapshot = action.early ? earlyAbsorbSnapshot(state, summary, root) : null;
    const before = { failed: summary.failed, skipped: summary.skipped };
    const ran = await runAction({ action, state, summary, turn, floor, now });
    settleSessionBanner({ state, summary, before, action, outcome: ran, errOut });
    const outcome = snapshot ? settleEarlyAbsorb({ outcome: ran, snapshot, state, summary, errOut }) : ran;
    if (outcome.next === "stop") return stop(outcome.stopReason, outcome.exitCode);
  }
}

export async function guardedTicketLoop(args) {
  try {
    return await ticketLoop(args);
  } catch (e) {
    args.errOut.write(`AFK queue: the loop crashed — ${e?.stack ?? e?.message ?? e}\n`);
    failOpen({ state: args.state, errOut: args.errOut, detail: `the queue loop crashed (${e?.message ?? e})` });
    args.state.lastRefusal = crashRefusal(`loop crashed: ${e?.message ?? e}`);
    args.summary.failed++;
    return args.stop("queue loop crashed", 1);
  }
}
