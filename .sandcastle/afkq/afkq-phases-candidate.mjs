import { defaultShapeGate, defaultSuiteGate, deepGateRequired, STAGING_BRANCH } from "../afksync.mjs";
import { MS_PER_MINUTE } from "./afkq-constants.mjs";
import { defaultProbeGate, defaultProbeSandbox } from "./afkq-declaredred.mjs";
import { runLandingCandidate } from "./afkq-landingcandidate.mjs";
import { boundaryFloorSecs, candidateWholeTreeMeasurement } from "./afkq-settings.mjs";
import { crashRefusal } from "./afkq-summary.mjs";

export function candidateRemainingSecs({ minutesValue, startedAt, now }) {
  return minutesValue > 0 ? Math.max(0, Math.round((minutesValue * MS_PER_MINUTE - (now() - startedAt)) / 1000)) : null;
}

export function candidateFloorSkip({ floor, remainingBeforeCandidate, night, errOut }) {
  const why = `the boundary floor (${floor.secs}s) reserves the remaining ${remainingBeforeCandidate}s — the candidate is diagnostic and never eats the boundary's reserve`;
  night.candidate = { skipped: why, skippedForFloor: true };
  errOut.write(`AFK queue: the landing-candidate phase is skipped — ${why}.\n`);
  return { floor, stopped: false };
}

export function candidatePhaseFacts(candidate) {
  if (candidate.record?.skipped) return { skipped: candidate.record.skipped.why };
  return {
    verdicts: candidate.record?.verdicts ?? null,
    durations: candidate.record?.durations ?? null,
    refusal: candidate.refusal ? candidate.stopReason : null,
    declaredRed: candidate.declaredRed ?? null,
  };
}

export function candidateCrash({ e, state, night, errOut, stop }) {
  errOut.write(`AFK queue: the landing-candidate phase crashed (${e?.message ?? e}) — the candidate tree is unchecked, so the night stops rather than writing on it.\n`);
  state.lastRefusal = crashRefusal(`landing-candidate phase crashed: ${e?.message ?? e}`);
  night.candidate = { crashed: String(e?.message ?? e) };
  return { stopped: true, exit: stop("landing candidate crashed — no ticket session starts", 1) };
}

export async function candidatePhase({ root, sandbox, hooks, probeGate, probeSandbox, suiteGate, baseline, probe, turn, state, night, now, errOut, out, outboxDir, minutesValue, startedAt, initialFloor, computeFloor, stop }) {
  let floor = initialFloor;
  const remainingBeforeCandidate = candidateRemainingSecs({ minutesValue, startedAt, now });
  if (remainingBeforeCandidate !== null && remainingBeforeCandidate < floor.secs) {
    return candidateFloorSkip({ floor, remainingBeforeCandidate, night, errOut });
  }
  try {
    const candidate = await runLandingCandidate({
      root,
      sandbox,
      hooks,
      gate: probeGate ?? defaultProbeGate(process.env),
      createSandbox: probeSandbox ?? defaultProbeSandbox,
      hostGate: suiteGate ?? defaultSuiteGate(process.env),
      baseline,
      probe,
      turn,
      state,
      now,
      errOut,
      outboxDir,
    });
    night.candidateRecord = candidate.record ?? null;
    night.candidate = candidatePhaseFacts(candidate);
    if (candidate.declaredRed) night.declaredRed = candidate.declaredRed;
    if (candidate.refusal) {
      state.lastRefusal = candidate.refusal;
      return { stopped: true, exit: stop(candidate.stopReason, 1) };
    }
    floor = computeFloor(candidate);
    night.floor = floor;
  } catch (e) {
    return candidateCrash({ e, state, night, errOut, stop });
  }
  return { floor, stopped: false };
}

export function floorMeasurements({ baseline, candidate }) {
  const out = [];
  const baselineSecs = baseline?.record?.durationSecs;
  if (Number.isFinite(baselineSecs) && baselineSecs >= 0) out.push({ secs: baselineSecs, source: "the host baseline's system-full run" });
  const candidateMeasurement = candidateWholeTreeMeasurement(candidate?.record);
  if (candidateMeasurement) out.push(candidateMeasurement);
  return out.sort((a, b) => b.secs - a.secs);
}

export function computeInvocationFloor({ root, baseline, candidate, suiteGate, shapeGate, deepGate, deepDefaults, landed, staged = null }) {
  const suite = suiteGate ?? defaultSuiteGate(process.env);
  const shape = shapeGate ?? defaultShapeGate();
  const deep = deepGate ?? deepDefaults;
  const measured = floorMeasurements({ baseline, candidate })[0] ?? null;
  const deepSecs = deepGateRequired({ root, branch: STAGING_BRANCH, gate: deep, landedTickets: staged ? new Set([...(landed ?? []), ...staged]) : landed, extraTickets: 1 }) ? deep.timeoutSecs : 0;
  const floor = boundaryFloorSecs({
    wholeTreeSecs: measured?.secs ?? suite.timeoutSecs,
    shapeSecs: shape.timeoutSecs,
    deepSecs,
  });
  floor.measurement = measured
    ? `${measured.source} — the worst host whole-tree run this invocation`
    : `nothing measured yet — the whole-tree gate's own bound (${suite.timeoutSecs}s) stands in`;
  return floor;
}

export function pendingSessionNames(state) {
  const names = [];
  if (state.retryAction) names.push("the queued ticket retry");
  if (state.repairPending) names.push("the repair session");
  if (state.pendingAbsorb) names.push("the absorb session");
  return names;
}

export function floorStopAction({ state, maxMinutes, floor, now }) {
  if (!floor || maxMinutes <= 0) return null;
  const elapsedMs = now() - state.startedAt;
  const budgetMs = maxMinutes * MS_PER_MINUTE;
  if (elapsedMs + floor.secs * 1000 <= budgetMs) return null;
  const remainingSecs = Math.max(0, Math.round((budgetMs - elapsedMs) / 1000));
  const pending = pendingSessionNames(state);
  return {
    mode: "stop",
    stopReason: `the boundary floor reserves ${floor.secs}s of the AFK_MAX_MINUTES budget (${maxMinutes} min — ${remainingSecs}s left): no further ticket session starts${pending.length > 0 ? `; not started: ${pending.join(", ")}` : ""}`,
    exitCode: 0,
    stopKind: "floor",
  };
}
