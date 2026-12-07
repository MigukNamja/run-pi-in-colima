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
    errOut.write(`AFK queue: the host baseline phase crashed (${e?.message ?? e}) — the tree is unchecked, so the night stops rather than writing on it.\n`);
    state.lastRefusal = crashRefusal(`host baseline phase crashed: ${e?.message ?? e}`);
    night.baseline = { crashed: String(e?.message ?? e) };
    return { stopped: true, exit: stop("host baseline crashed — no ticket session starts", 1) };
  }
  return { baseline, stopped: false };
}

export async function repairRedProbe({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh, turn, probe, runProbe, stop }) {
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
  const runProbe = () =>
    runContainerProbe({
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
  let probe = null;
  try {
    probe = await runProbe();
  } catch (e) {
    errOut.write(`AFK queue: the container probe phase crashed (${e?.message ?? e}) — the container is unchecked, so the night stops rather than writing in it.\n`);
    state.lastRefusal = crashRefusal(`container probe phase crashed: ${e?.message ?? e}`);
    night.probe = { crashed: String(e?.message ?? e) };
    return { stopped: true, exit: stop("container probe crashed — no ticket session starts", 1) };
  }
  night.probe = phaseFacts(probe);
  night.probeRecord = probe?.record ?? null;
  if (!probe.refusal) return { probe, stopped: false };
  state.lastRefusal = probe.refusal;
  if (!probeRepairable(probe, state, night.humanOnly === true)) return { stopped: true, exit: stop(probe.stopReason, 1) };
  return await repairRedProbe({ root, sandbox, hooks, probeGate, probeSandbox, baseline, night, now, errOut, out, outboxDir, state, summary, gh, turn, probe, runProbe, stop });
}
