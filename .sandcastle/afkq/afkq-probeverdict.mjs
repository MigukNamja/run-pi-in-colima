import assert from "node:assert/strict";

import { classifyBaselineAttempt } from "./afkq-baselineparse.mjs";

export function failingOutcome(outcome) {
  assert(typeof outcome === "string", `failingOutcome was handed the census outcome ${JSON.stringify(outcome)} and compares it against two literals, so an outcome that is not a string reads as passing and a red step is judged green`);
  assert(["pass", "fail", "skip", "capability", "not-run"].includes(outcome), `failingOutcome judged the census outcome ${JSON.stringify(outcome)}, which is one applyBaselineHeader and applyBaselineVerdict record for a step — an outcome outside them is a census this parser does not produce`);
  return outcome === "fail" || outcome === "capability";
}

export function probeBucket(hf, cf) {
  assert(typeof hf === "boolean", `probeBucket was asked to bucket the host side of a probe as ${JSON.stringify(hf)}, and failingOutcome answers with a boolean — a truthy value that is not one files a host pass under a host failure`);
  assert(typeof cf === "boolean", `and the container side arrived as ${JSON.stringify(cf)}: probeBucket decides "both" against "container-only" on these two booleans, so a container value that is not one buckets a container failure as a pass`);
  if (hf && cf) return "both";
  if (cf) return "container-only";
  if (hf) return "host-only";
  return "pass-both";
}

export function censusRows({ containerCensus, hostCensus, bucketOf }) {
  assert(typeof containerCensus === "object" && typeof hostCensus === "object", `the differential walks the container census of type ${typeof containerCensus} against the host census of type ${typeof hostCensus} over one shared step list, and a census that is not an object holds no steps to walk`);
  const steps = [...new Set([...Object.keys(containerCensus ?? {}), ...Object.keys(hostCensus ?? {})])].sort();
  const rows = steps.map((step) => {
    const container = containerCensus?.[step]?.outcome ?? "not-run";
    const host = hostCensus?.[step]?.outcome ?? "not-run";
    return { step, container, host, bucket: bucketOf({ container, host }) };
  });
  assert(rows.every((row) => typeof row.step === "string" && row.step.length > 0), `the differential named ${rows.length} step${rows.length === 1 ? "" : "s"} across the two censuses, and a blank step name matches no bucket, no census entry and no failing set downstream`);
  return rows;
}

export function probeDifferential(hostCensus, containerCensus) {
  const rows = censusRows({ containerCensus, hostCensus, bucketOf: ({ host, container }) => probeBucket(failingOutcome(host), failingOutcome(container)) });
  assert(rows.every((row) => ["both", "container-only", "host-only", "pass-both"].includes(row.bucket)), `probeDifferential labelled ${rows.length} step${rows.length === 1 ? "" : "s"} of the two censuses, and the probe record prints each row's bucket — a bucket outside these four is a name nothing in the record reads`);
  assert(rows.every((row) => row.bucket !== "both" || (failingOutcome(row.host) && failingOutcome(row.container))), `probeDifferential called a step red on both sides while the container answered ${JSON.stringify(rows.find((r) => r.bucket === "both")?.container)} and the host ${JSON.stringify(rows.find((r) => r.bucket === "both")?.host)}, and the record would then print a repair the two runs never both showed`);
  return rows;
}

export function classifyProbeAttempt(a) {
  assert(typeof a === "object", `classifyProbeAttempt read the probe attempt of type ${typeof a} and hands it to the baseline parser, which reads status, timedOut, error and output off it`);
  assert(typeof a.output === "string", `classifyProbeAttempt parsed the attempt's captured output of type ${typeof a.output} into a census, and its runner assigns the log's text before it classifies — a census built from a missing read would report every step as not-run`);
  const cls = classifyBaselineAttempt(a);
  if (cls.verdict === "green" && Object.keys(cls.parsed?.census ?? {}).length === 0) {
    return { ...cls, verdict: "unknown", kind: "unknown", note: "no step output captured" };
  }
  return cls;
}

export function misconfiguredProbeVerdict(gate) {
  assert(typeof gate === "object", `misconfiguredProbeVerdict reads argv and timeoutSecs off the probe gate that defaultProbeGate builds as an object, and a gate that is not an object is a config the caller mis-parsed — reporting it as "misconfigured probe gate" would hide the real fault`);
  assert(Array.isArray(gate.argv) || gate.argv == null, `the probe gate carried argv of ${typeof gate.argv} into a check that asks whether it is a list of arguments, and a gate whose argv is neither a list nor absent is the caller's mistake rather than a gate this function exists to report`);
  if (Array.isArray(gate?.argv) && gate.argv.length > 0 && gate.timeoutSecs > 0) return null;
  return { verdict: "unknown", kind: "unknown", step: null, domain: null, install: null, note: "misconfigured probe gate", parsed: { census: {} } };
}

export function probeFailingSteps(census) {
  assert(typeof census === "object", `probeFailingSteps listed the failing steps of the census of type ${typeof census}, and it walks that census's entries — the record's failing list comes from these steps and not from the gate's exit code`);
  const failing = Object.entries(census)
    .filter(([, v]) => failingOutcome(v.outcome))
    .map(([step, v]) => ({ step, outcome: v.outcome, install: v.install ?? null }));
  assert(failing.every((f) => f.install === null || typeof f.install === "string"), `probeFailingSteps kept ${failing.length} failing step${failing.length === 1 ? "" : "s"}, and the record and the refusal print each one's install line as the tool the run lacks — a non-string install would print as an object the human cannot act on`);
  return failing;
}

export function probeSuiteFailure(classification) {
  assert(typeof classification === "object", `probeSuiteFailure built a failing row from the classification of type ${typeof classification}, reading its step, domain, kind and install`);
  assert(classification.step === null || typeof classification.step === "string", `the classification named the step ${JSON.stringify(classification.step)} for a failure it blames on the suite, and the record prints that name — a step that is neither a name nor null would be printed as an object`);
  return {
    step: classification.step ?? classification.domain ?? "suite",
    outcome: classification.kind === "capability" ? "capability" : "fail",
    install: classification.install ?? null,
  };
}

export function probeFailingSet(classification) {
  assert(typeof classification === "object", `probeFailingSet read the failing steps off the probe's last classification of type ${typeof classification}, which is the attempt its runner kept or the verdict misconfiguredProbeVerdict returned`);
  assert(["green", "red-capability", "red-suite", "unknown"].includes(classification.verdict), `probeFailingSet judged the classification's verdict ${JSON.stringify(classification.verdict)} against the four the baseline parser records, and only a green one with no failing step collapses to the suite's own failure`);
  if (classification.verdict === "unknown" || !classification.parsed) return null;
  const failing = probeFailingSteps(classification.parsed.census ?? {});
  if (classification.verdict === "green" || failing.length > 0) return failing;
  return [probeSuiteFailure(classification)];
}

export function probeVerdict({ classification, waivers }) {
  assert(typeof classification === "object", `probeVerdict judged the probe's last classification of type ${typeof classification} and reads its verdict, its kind and its parsed census off it to decide whether the container is green`);
  assert(waivers == null || Array.isArray(waivers), `probeVerdict matched the probe's failures against a waiver pool of type ${typeof waivers}, and it spreads that pool to hand one waiver to one step — a pool that is neither absent nor a list spreads into characters, and a failing step would be excused by a letter of it`);
  const failing = probeFailingSet(classification);
  if (failing === null) return { verdict: "unknown", consumed: [], unwaivered: [], failing: [] };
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
  if (unwaivered.length > 0) return { verdict: "red", consumed, unwaivered, failing };
  return { verdict: consumed.length > 0 ? "green-modulo-waivers" : "green", consumed, unwaivered, failing };
}
