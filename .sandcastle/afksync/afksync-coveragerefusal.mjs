

export function defaultCoverageGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_COVERAGE_TIMEOUT_SECS ?? "", 10);
  return { timeoutSecs: Number.isFinite(n) && n > 0 ? n : 30 };
}

export function coverageMisconfigRefusal(gate) {
  if (Number.isFinite(gate?.timeoutSecs) && gate.timeoutSecs > 0) return null;
  return {
    kind: "coverage",
    repair: "the coverage gate is misconfigured (no time bound) — the scoring pass cannot be bounded, so nothing lands (fail closed).",
    mergeErr: null,
    detail: "coverage gate misconfigured",
  };
}

export function coverageBasisRefusal({ why, tree, lcovPath }) {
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
  const count =
    verdict.kind === "coverage"
      ? verdict.lines?.length ?? 0
      : (verdict.unmeasuredFiles?.length ?? 0) + (verdict.shellFiles?.length ?? 0) + (verdict.foreignPaths?.length ?? 0) + (verdict.foreignContent?.length ?? 0);
  const kind = verdict.kind === "untraceable" ? "untraceable" : "coverage";
  return {
    kind,
    repair: verdict.repair,
    mergeErr: tail,
    detail: `diffcov verdict: refuse (${verdict.kind}) — ${verdict.detail} (${count} named location${count === 1 ? "" : "s"})`,
  };
}

export function coverageRunnerRefusal({ step, gate }) {
  return {
    kind: "coverage",
    repair: `the coverage scoring pass did not produce a usable verdict (exit ${step.r.status}${step.r.timedOut ? `, killed at the ${gate.timeoutSecs}s bound` : ""}) — a did-not-run outcome is a failure at a gate, never a skip: nothing lands. The captured output is below; fix the boundary's inputs and re-run.`,
    mergeErr: step.tail,
    detail: "the diffcov scorer produced no verdict",
  };
}
