import assert from "node:assert/strict";
import { runHostBaseline } from "./afkq-baseline.mjs";
import { defaultBaselineGate } from "./afkq-baselineparse.mjs";
import { DECLARED_RED_FILE } from "./afkq-constants.mjs";
import { runContainerProbe } from "./afkq-containerprobe.mjs";
import { declaredRedBaseline, declaredRedCheck, defaultProbeGate, defaultProbeSandbox, probeRedSummary, probeRepairable, writeDeclaredRed } from "./afkq-declaredred.mjs";
import { runMainRedRepair } from "./afkq-mainred.mjs";
import { runProbeRedRepair } from "./afkq-probered.mjs";
import { phaseFacts } from "./afkq-reporttext.mjs";
import { crashRefusal } from "./afkq-summary.mjs";

export async function baselinePhase({ root, baselineGate, ghFn, turn, state, summary, night, now, errOut, out, stop }) {
  assert(typeof root === "string", `baselinePhase runs the host baseline under ${JSON.stringify(root)} before any ticket session starts on it`);
  assert(typeof stop === "function", `baselinePhase stops the night through ${JSON.stringify(typeof stop)}; a phase that cannot stop writes tickets onto an unchecked tree`);
  let baseline = null;
  try {
    baseline = await runHostBaseline({ root, gate: baselineGate ?? defaultBaselineGate(process.env), gh: ghFn, now, errOut });
    night.baseline = phaseFacts(baseline);
    if (baseline.refusal) {
      state.lastRefusal = baseline.refusal;
      if (baseline.record?.verdict === "red-suite" && !baseline.record?.note) {
        const repair = await runMainRedRepair({ root, gh: ghFn, turn, baseline, state, summary, errOut, out });
        if (!repair.ok) return { stopped: true, exit: stop(repair.stopReason, 1) };
      } else {
        return { stopped: true, exit: stop(baseline.stopReason, 1) };
      }
    }
  } catch (e) {
    const crash = e?.message ?? e;
    errOut.write(`AFK queue: the host baseline phase crashed (${crash}) — the tree is unchecked, so the night stops rather than writing on it.\n`);
    state.lastRefusal = crashRefusal(`host baseline phase crashed: ${crash}`);
    night.baseline = { crashed: String(crash) };
    return { stopped: true, exit: stop("host baseline crashed — no ticket session starts", 1) };
  }
  return { baseline, stopped: false };
}

export async function repairRedProbe({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh, turn, probe, runProbe, stop }) {
  assert(typeof outboxDir === "string", `repairRedProbe re-runs the container probe into ${JSON.stringify(outboxDir)}, the outbox the boundary collects the repaired tree's artifact from`);
  assert(typeof probe === "object", `repairRedProbe was handed the probe that came back red as ${typeof probe}; its record is what the repair reads the first failure off`);
  state.probeRepairUsed = true;
  const repair = await runProbeRedRepair({ root, gh, turn, state, summary, errOut, out, probe, humanOnly: night.humanOnly === true });
  if (!repair.ok) return { stopped: true, exit: stop(repair.stopReason, 1) };
  night.probeRepair = { firstVerdict: probe.record?.verdict ?? "red", firstFailure: probeRedSummary(probe.record), issueNumber: repair.issueNumber };
  errOut.write(`AFK queue: the probe-red repair landed via the boundary — the container probe runs once more on the repaired tree; its verdict is the launch's claim about the container.\n`);
  let again = null;
  try {
    again = await runProbe();
  } catch (e) {
    errOut.write(`AFK queue: the re-probe after the repair crashed (${e?.message ?? e}) — the container is unchecked on the repaired tree, so no ticket session starts.\n`);
    return { stopped: true, exit: stop("container probe crashed on the re-probe after the probe-red repair — no ticket session starts", 1) };
  }
  night.probe = phaseFacts(again);
  night.probeRecord = again?.record ?? null;
  if (!again.refusal) return { probe: again, stopped: false };
  const declared = declaredRedBaseline(root, again.record);
  const path = writeDeclaredRed(root, declared, { issueNumber: repair.issueNumber, firstFailure: probeRedSummary(probe.record) });
  state.declaredRed = declared;
  night.declaredRed = { ...declared, file: path, issueNumber: repair.issueNumber };
  errOut.write(
    `AFK queue: the container is still red after the repair (${probeRedSummary(again.record)}) — declared red for this night: work continues, and a landing is refused when the container's failing set grows beyond { steps: [${declared.steps.join(", ")}], tests: [${declared.tests.join(", ")}] } (.sandcastle/${DECLARED_RED_FILE}). Only a NEW failure may not publish.\n`,
  );
  if (turn?.syncArgs) {
    turn.syncArgs.declaredRed = {
      baseline: declared,
      check: declaredRedCheck({
        root,
        gate: probeGate ?? defaultProbeGate(process.env),
        createSandbox: probeSandbox ?? defaultProbeSandbox,
        sandbox,
        hooks,
        now,
        errOut,
        outboxDir,
        baseline: declared,
      }),
    };
  }
  return { probe: again, stopped: false, declaredRed: true };
}

export async function probePhase({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh, turn, stop }) {
  const runProbe = () => {
    assert(typeof now === "function", `runProbe stamps the probe's records from ${JSON.stringify(typeof now)}; the launch's clock is what the record says the container ran on`);
    assert(typeof errOut.write === "function", `runProbe reports the probe's own refusals to ${JSON.stringify(typeof errOut.write)}, which is the run's stderr`);
    return runContainerProbe({
      root,
      sandbox,
      hooks,
      gate: probeGate ?? defaultProbeGate(process.env),
      createSandbox: probeSandbox ?? defaultProbeSandbox,
      baseline,
      now,
      errOut,
      outboxDir,
    });
  };
  assert(typeof root === "string", `probePhase runs the container probe under ${JSON.stringify(root)} with the sandbox the launch provisioned`);
  assert(typeof stop === "function", `probePhase stops the night through ${JSON.stringify(typeof stop)}; an unchecked container is a night that does not start tickets`);
  let probe = null;
  try {
    probe = await runProbe();
  } catch (e) {
    const crash = e?.message ?? e;
    errOut.write(`AFK queue: the container probe phase crashed (${crash}) — the container is unchecked, so the night stops rather than writing in it.\n`);
    state.lastRefusal = crashRefusal(`container probe phase crashed: ${crash}`);
    night.probe = { crashed: String(crash) };
    return { stopped: true, exit: stop("container probe crashed — no ticket session starts", 1) };
  }
  night.probe = phaseFacts(probe);
  night.probeRecord = probe?.record ?? null;
  if (!probe.refusal) return { probe, stopped: false };
  state.lastRefusal = probe.refusal;
  if (!probeRepairable(probe, state, night.humanOnly === true)) return { stopped: true, exit: stop(probe.stopReason, 1) };
  return await repairRedProbe({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh, turn, probe, runProbe, stop });
}
