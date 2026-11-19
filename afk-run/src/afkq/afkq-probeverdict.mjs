import { classifyBaselineAttempt } from "./afkq-baselineparse.mjs";

export function failingOutcome(outcome) {
  return outcome === "fail" || outcome === "capability";
}

export function probeBucket(hf, cf) {
  if (hf && cf) return "both";
  if (cf) return "container-only";
  if (hf) return "host-only";
  return "pass-both";
}

export function probeDifferential(hostCensus, containerCensus) {
  const steps = [...new Set([...Object.keys(hostCensus ?? {}), ...Object.keys(containerCensus ?? {})])].sort();
  return steps.map((step) => {
    const host = hostCensus?.[step]?.outcome ?? "not-run";
    const container = containerCensus?.[step]?.outcome ?? "not-run";
    return { step, host, container, bucket: probeBucket(failingOutcome(host), failingOutcome(container)) };
  });
}

export function classifyProbeAttempt(a) {
  const cls = classifyBaselineAttempt(a);
  if (cls.verdict === "green" && Object.keys(cls.parsed?.census ?? {}).length === 0) {
    return { ...cls, verdict: "unknown", kind: "unknown", note: "no step output captured" };
  }
  return cls;
}

export function misconfiguredProbeVerdict(gate) {
  if (Array.isArray(gate?.argv) && gate.argv.length > 0 && gate.timeoutSecs > 0) return null;
  return { verdict: "unknown", kind: "unknown", step: null, domain: null, install: null, note: "misconfigured probe gate", parsed: { census: {} } };
}

export function probeFailingSteps(census) {
  return Object.entries(census)
    .filter(([, v]) => failingOutcome(v.outcome))
    .map(([step, v]) => ({ step, outcome: v.outcome, install: v.install ?? null }));
}

export function probeSuiteFailure(classification) {
  return {
    step: classification.step ?? classification.domain ?? "suite",
    outcome: classification.kind === "capability" ? "capability" : "fail",
    install: classification.install ?? null,
  };
}

export function probeFailingSet(classification) {
  if (classification.verdict === "unknown" || !classification.parsed) return null;
  const failing = probeFailingSteps(classification.parsed.census ?? {});
  if (classification.verdict === "green" || failing.length > 0) return failing;
  return [probeSuiteFailure(classification)];
}

export function applyWaivers(failing, waivers) {
  const consumed = [];
  const unwaivered = [];
  const pool = [...(waivers ?? [])];
  for (const f of failing) {
    const idx = pool.findIndex((w) => w.step === f.step);
    if (idx < 0) {
      unwaivered.push(f);
      continue;
    }
    consumed.push({ ...pool[idx], outcome: f.outcome });
    pool.splice(idx, 1);
  }
  return { consumed, unwaivered };
}

export function probeVerdict({ classification, waivers }) {
  const failing = probeFailingSet(classification);
  if (failing === null) return { verdict: "unknown", consumed: [], unwaivered: [], failing: [] };
  const { consumed, unwaivered } = applyWaivers(failing, waivers);
  if (unwaivered.length > 0) return { verdict: "red", consumed, unwaivered, failing };
  return { verdict: consumed.length > 0 ? "green-modulo-waivers" : "green", consumed, unwaivered, failing };
}
