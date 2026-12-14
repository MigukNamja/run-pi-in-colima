import assert from "node:assert/strict";

import { defaultShapeGate, defaultSuiteGate, deepGateRequired, STAGING_BRANCH } from "../afksync.mjs";
import { MS_PER_MINUTE } from "./afkq-constants.mjs";
import { defaultProbeGate, defaultProbeSandbox } from "./afkq-declaredred.mjs";
import { runLandingCandidate } from "./afkq-landingcandidate.mjs";
import { boundaryFloorSecs, candidateWholeTreeMeasurement } from "./afkq-settings.mjs";
import { crashRefusal } from "./afkq-summary.mjs";

export function candidateRemainingSecs({ minutesValue, startedAt, now }) {
  assert(typeof now === "function", `candidateRemainingSecs measured the night's remaining budget against now(), the clock the run injected, and a now that is not a function would measure against a string and hand the floor skip a number that is never less than the reserve`);
  const remainingSecs = minutesValue > 0 ? Math.max(0, Math.round((minutesValue * MS_PER_MINUTE - (now() - startedAt)) / 1000)) : null;
  assert(remainingSecs === null || Number.isInteger(remainingSecs), `candidateRemainingSecs resolved the candidate's remaining seconds to ${remainingSecs} against a budget of ${JSON.stringify(minutesValue)} minute(s) started at ${JSON.stringify(String(startedAt))}, and the phase skips the candidate whenever that number falls under the floor — a value that is not a whole number of seconds is NaN to that comparison and never skips`);
  return remainingSecs;
}

export function candidateFloorSkip({ floor, remainingBeforeCandidate, night, errOut }) {
  assert(remainingBeforeCandidate < floor.secs, `the candidate phase skipped with ${remainingBeforeCandidate}s left against a boundary reserve of ${floor.secs}s, and the reserve is the whole reason for the skip — a budget that does hold the reserve should have run the candidate, not skipped it`);
  assert(Number.isFinite(floor.secs), `the skip told the night the boundary floor is ${JSON.stringify(floor.secs)}s and printed that number to the operator, and the floor the launch computed carries a finite number of seconds to reserve`);
  const why = `the boundary floor (${floor.secs}s) reserves the remaining ${remainingBeforeCandidate}s — the candidate is diagnostic and never eats the boundary's reserve`;
  night.candidate = { skipped: why, skippedForFloor: true };
  errOut.write(`AFK queue: the landing-candidate phase is skipped — ${why}.\n`);
  return { floor, stopped: false };
}

export function candidatePhaseFacts(candidate) {
  assert(typeof candidate === "object", `candidatePhaseFacts summarised the phase result of type ${typeof candidate} into the night's record, reading the record, the refusal and the declared-red verdict the candidate wrote`);
  const skipped = candidate.record?.skipped;
  if (skipped) {
    assert(typeof skipped.why === "string", `the night report prints the candidate's reason for skipping from this fact, and the phase handed it ${JSON.stringify(skipped.why)} — a reason that is not a string prints as the record's own shape rather than as the reason`);
    return { skipped: skipped.why };
  }
  return {
    verdicts: candidate.record?.verdicts ?? null,
    durations: candidate.record?.durations ?? null,
    refusal: candidate.refusal ? candidate.stopReason : null,
    declaredRed: candidate.declaredRed ?? null,
  };
}

export function candidateCrash({ e, state, night, errOut, stop }) {
  assert(typeof stop === "function", `the crashed candidate phase hands the night its exit through stop, and the night starts no ticket session while the candidate tree is unchecked — a stop that is not a function would crash the crash handler and leave the run holding a refused tree`);
  assert(typeof night === "object" && night !== null, `the crashed candidate phase recorded the crash into the night of type ${typeof night}, which is what the morning report reads to say the candidate tree went unchecked`);
  const crash = e?.message ?? e;
  errOut.write(`AFK queue: the landing-candidate phase crashed (${crash}) — the candidate tree is unchecked, so the night stops rather than writing on it.\n`);
  state.lastRefusal = crashRefusal(`landing-candidate phase crashed: ${crash}`);
  night.candidate = { crashed: String(crash) };
  return { stopped: true, exit: stop("landing candidate crashed — no ticket session starts", 1) };
}

export async function candidatePhase({ root, sandbox, hooks, probeGate, probeSandbox, suiteGate, baseline, probe, turn, state, night, now, errOut, out, outboxDir, minutesValue, startedAt, initialFloor, computeFloor, stop }) {
  assert(root.length > 0, `candidatePhase froze the candidate and probed it in the tree at root, and an empty root would freeze a candidate out of the launcher's working directory instead of the tree this run lands into`);
  assert(typeof errOut.write === "function", `candidatePhase wrote the skip, crash and refusal lines to errOut, and the operator reads the phase's outcome from that stream — a stream that is not an object would fail the phase after the candidate tree was already frozen`);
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
  assert((baseline == null || typeof baseline === "object") && (candidate == null || typeof candidate === "object"), `floorMeasurements read a host baseline of type ${typeof baseline} and a candidate of type ${typeof candidate} for their recorded durations, and it reaches through both with a dotted path — anything that is neither absent nor a record has no duration, and a run that never finished would measure as a whole-tree floor`);
  const out = [];
  const baselineSecs = baseline?.record?.durationSecs;
  if (Number.isFinite(baselineSecs) && baselineSecs >= 0) out.push({ secs: baselineSecs, source: "the host baseline's system-full run" });
  const candidateMeasurement = candidateWholeTreeMeasurement(candidate?.record);
  if (candidateMeasurement) out.push(candidateMeasurement);
  const measurements = out.sort((a, b) => b.secs - a.secs);
  assert(measurements.every((m) => Number.isFinite(m.secs) && m.secs >= 0), `floorMeasurements offered the invocation ${measurements.length} host whole-tree measurement${measurements.length === 1 ? "" : "s"}, and the boundary floor reserves the worst of them — a measurement that is not a finite number of seconds reserves a floor the night cannot run in`);
  return measurements;
}

export function computeInvocationFloor({ root, baseline, candidate, suiteGate, shapeGate, deepGate, deepDefaults, landed, staged = null }) {
  assert(typeof landed.size === "number", `computeInvocationFloor counted ${JSON.stringify(landed?.size)} ticket(s) this run landed against the deep gate's minimum, and that count decides whether the floor reserves the deep gate's own timeout — a landed value with no size counts nothing, and the floor reserves a night the deep gate cannot run in`);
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
  assert(floor.secs > 0, `the invocation floor resolved to ${floor.secs}s (${floor.arithmetic}), and the night stops a ticket session whenever the budget cannot hold it — a floor that is not a positive number of seconds stops the night at once or never`);
  floor.measurement = measured
    ? `${measured.source} — the worst host whole-tree run this invocation`
    : `nothing measured yet — the whole-tree gate's own bound (${suite.timeoutSecs}s) stands in`;
  return floor;
}

export function pendingSessionNames(state) {
  assert(typeof state === "object" && state !== null, `pendingSessionNames read the sessions still to come out of the run state of type ${typeof state}, which is what the floor stop names in the reason the night prints`);
  const names = [];
  if (state.retryAction) names.push("the queued ticket retry");
  if (state.repairPending) names.push("the repair session");
  if (state.pendingAbsorb) names.push("the absorb session");
  assert(names.every((n) => ["the queued ticket retry", "the repair session", "the absorb session"].includes(n)), `pendingSessionNames reported ${JSON.stringify(names)} as the sessions the floor stop will not start, and that reason is the operator's only account of what the night left undone — a name outside this three is a session nobody reads about`);
  return names;
}

export function floorStopAction({ state, maxMinutes, floor, now }) {
  assert(Number.isFinite(maxMinutes), `floorStopAction weighed the night's budget against ${JSON.stringify(maxMinutes)} minutes, and the guard below lets every value that is not at most zero through — a budget of NaN compares false against the elapsed time, so the reserve would never fit and the night would stop every run at the boundary`);
  assert(typeof state.startedAt === "number", `the floor stop measured the budget from the run's own start, ${JSON.stringify(state.startedAt)}, and a start that is not a number leaves the elapsed time NaN — the reserve comparison is then never satisfied and the floor stops the night at the wrong moment or never`);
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
