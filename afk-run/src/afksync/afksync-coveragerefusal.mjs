import assert from "node:assert/strict";

export function defaultCoverageGate(env = process.env) {
  assert(env === null || typeof env === "object", `defaultCoverageGate read the coverage bound out of ${JSON.stringify(env)}; the gate's own env is what a boundary override lands on`);
  const n = Number.parseInt(env?.AFK_COVERAGE_TIMEOUT_SECS ?? "", 10);
  const timeoutSecs = Number.isFinite(n) && n > 0 ? n : 30;
  assert(Number.isFinite(timeoutSecs) && timeoutSecs > 0, `the coverage gate is held to ${JSON.stringify(timeoutSecs)}s and killed past it, and a bound that is not a positive count of seconds would leave the scoring pass unbounded`);
  assert(!Number.isFinite(n) || n <= 0 || timeoutSecs === n, `a usable AFK_COVERAGE_TIMEOUT_SECS is the bound the gate is held to, and a gate that ignored the ${JSON.stringify(n)}s the operator set would run the scoring pass for a bound nobody asked for`);
  return { timeoutSecs };
}

export function coverageMisconfigRefusal(gate) {
  assert(typeof gate === "object", `coverageMisconfigRefusal was handed the coverage gate as ${typeof gate}; the gate table builds it from the resolved coverage entry, and a non-object names no bound at all`);
  const bound = gate?.timeoutSecs;
  assert(bound === undefined || typeof bound === "number", `coverageMisconfigRefusal read a timeout bound of ${JSON.stringify(bound)} off the coverage gate; a bound that is present but not a number is the misconfiguration it refuses on`);
  if (Number.isFinite(gate?.timeoutSecs) && gate.timeoutSecs > 0) return null;
  return {
    kind: "coverage",
    repair: "the coverage gate is misconfigured (no time bound) — the scoring pass cannot be bounded, so nothing lands (fail closed).",
    mergeErr: null,
    detail: "coverage gate misconfigured",
  };
}

export function coverageBasisRefusal({ why, tree, lcovPath }) {
  assert(typeof why === "string" && why.length > 0, `coverageBasisRefusal refuses because ${JSON.stringify(why)}; the measured-only gate names the missing basis instead of passing an unmeasured tree`);
  assert(typeof tree === "string" && tree.length > 0, `coverageBasisRefusal names the judged tree ${JSON.stringify(tree)} with capture ${JSON.stringify(lcovPath)}, so the repair session can re-run the landing that produced it`);
  return {
    kind: "coverage",
    repair:
      `${why} — the changed-line gate is measured-only: with no basis for the judged tree it refuses, never passes. ` +
      `The reuse path produces the judged tree's capture itself (the #663 decoupling), so reaching this refusal means the gate declares no capture step or the produced basis was removed after the fact; re-run the landing and read the capture steps' output. ` +
      `Judged tree ${tree}; capture ${lcovPath}.`,
    mergeErr: null,
    detail: "coverage gate unmeasured",
  };
}

export function coverageVerdictRefusal({ verdict, tail }) {
  assert(typeof verdict === "object", `coverageVerdictRefusal was handed the scorer's verdict as ${typeof verdict}; a verdict that is not an object names no location to repair`);
  const count =
    verdict.kind === "coverage"
      ? verdict.lines?.length ?? 0
      : (verdict.unmeasuredFiles?.length ?? 0) + (verdict.shellFiles?.length ?? 0) + (verdict.foreignPaths?.length ?? 0) + (verdict.foreignContent?.length ?? 0);
  const kind = verdict.kind === "untraceable" ? "untraceable" : "coverage";
  assert(Number.isInteger(count), `coverageVerdictRefusal counted ${JSON.stringify(count)} named location(s) on a ${JSON.stringify(verdict.kind)} verdict; the detail's plural is built from this count`);
  return {
    kind,
    repair: verdict.repair,
    mergeErr: tail,
    detail: `diffcov verdict: refuse (${verdict.kind}) — ${verdict.detail} (${count} named location${count === 1 ? "" : "s"})`,
  };
}

export function coverageRunnerRefusal({ step, gate }) {
  assert(Number.isInteger(step?.r?.status), `coverageRunnerRefusal records the scorer's exit ${JSON.stringify(step?.r?.status)}: a pass that did not produce a verdict is a failure at the gate, never a skip`);
  assert(typeof gate.timeoutSecs === "number", `coverageRunnerRefusal reports the ${JSON.stringify(gate.timeoutSecs)}s bound the pass ran under, so the repair session knows what to raise`);
  return {
    kind: "coverage",
    repair: `the coverage scoring pass did not produce a usable verdict (exit ${step.r.status}${step.r.timedOut ? `, killed at the ${gate.timeoutSecs}s bound` : ""}) — a did-not-run outcome is a failure at a gate, never a skip: nothing lands. The captured output is below; fix the boundary's inputs and re-run.`,
    mergeErr: step.tail,
    detail: "the diffcov scorer produced no verdict",
  };
}
