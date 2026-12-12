import assert from "node:assert/strict";
import { parseBaselineOutput } from "./afkq-baselineparse.mjs";
import { DECLARED_RED_FILE, PROBE_BOUND_FALLBACK_SECS } from "./afkq-constants.mjs";
import { declaredRedBaseline, declaredRedCheck, writeDeclaredRed } from "./afkq-declaredred.mjs";
import { failingOutcome, probeFailingSteps } from "./afkq-probeverdict.mjs";

export function candidateHostCensus({ host, containerCensus, hostTranscript }) {
  assert(host === null || host === undefined || typeof host === "object", `a reused host run answers the candidate's census by copying the container's, and the queue handed it ${JSON.stringify(host)}, so there is no reuse flag to read`);
  if (host.reused) return Object.fromEntries(Object.keys(containerCensus).map((s) => [s, { outcome: "pass" }]));
  if (hostTranscript) return parseBaselineOutput(hostTranscript).census ?? {};
  assert(typeof containerCensus === "object" && containerCensus !== null, `a candidate with a host verdict but no transcript and no reuse carries the container's census, so the two runs are compared by ${JSON.stringify(containerCensus)}, and anything else leaves the differential with one side empty`);
  return null;
}

export function candidateFailures({ differential, launchFailedSteps, hostVerdict }) {
  assert(Array.isArray(differential), `the candidate's differential is the bucketed comparison the queue reads its failing set out of, and it is a ${typeof differential}, so every step of it would be scored as a failure the container caused`);
  assert(typeof launchFailedSteps.has === "function", `a step whose sandbox never launched is a pre-existing failure, not the candidate's, and the queue handed candidateFailures a launchFailedSteps that cannot answer whether a step launched`);
  const preExisting = [];
  const failing = [];
  for (const d of differential) {
    if (d.bucket !== "both" && d.bucket !== "container-only" && d.bucket !== "host-only") continue;
    if (launchFailedSteps.has(d.step)) {
      preExisting.push({ step: d.step, bucket: d.bucket });
      continue;
    }
    failing.push({ step: d.step, bucket: d.bucket, container: d.container, host: d.host });
  }
  if (hostVerdict === "red" && failing.length === 0) {
    failing.push({ step: "suite", bucket: "host-only", container: "not-run", host: "fail" });
  }
  return { preExisting, failing };
}

export function launchFailedSteps({ baseline, probe }) {
  assert(baseline === undefined || typeof baseline === "object", `the steps the sandbox could not launch start from the baseline run's own census (${JSON.stringify(baseline)}), and anything else would read a launch set the baseline never recorded`);
  assert(probe === undefined || typeof probe === "object", `they carry over from the probe's census too (${JSON.stringify(probe)}), and anything else would file the probe's own broken steps against the candidate`);
  return new Set(
    [...Object.entries(baseline?.record?.census ?? {}), ...Object.entries(probe?.record?.census ?? {})]
      .filter(([, v]) => failingOutcome(v.outcome))
      .map(([s]) => s),
  );
}

export function skippedCandidateRecord({ sel, state, budget, baselinePtr, probePtr, now }) {
  assert(typeof budget === "object" && budget !== null, `a skipped candidate still reports the night's probe budget it did not spend (${JSON.stringify(budget)}), and anything else would leave the report claiming a budget the night never ran against`);
  assert(typeof now === "function", `the record is stamped with the wall clock at the moment it is written (${JSON.stringify(now)}), and a clock that is not one would stamp a skipped candidate with an invalid date the report prints as its ranAt`);
  return {
    ranAt: new Date(now()).toISOString(),
    mode: "diagnostic",
    skipped: { why: sel.why },
    candidate: null,
    repairPending: Boolean(state?.pendingAbsorb),
    budget,
    baseline: baselinePtr,
    probe: probePtr,
  };
}

export function candidateRecord({ now, attempts, cand, state, containerVerdict, containerSecs, gate, attemptsLogs, containerCensus, host, hostCensus, differential, preExisting, failing, waivers, consumed, refusals, budget, baselinePtr, probePtr }) {
  assert(Array.isArray(attempts) && Array.isArray(waivers) && Array.isArray(refusals), `the candidate record is the night's whole accounting — ${attempts.length} attempt(s), ${waivers.length} waiver(s) available, ${refusals.length} refusal(s) — and a field that is not a list would print as a count of nothing`);
  assert(typeof host === "object" && host !== null, `the record reports the host run beside the container's (${JSON.stringify(host && host.verdict)}), and anything else would file the host half of the comparison under no verdict at all`);
  return {
    ranAt: attempts[0]?.startedAt ?? new Date(now()).toISOString(),
    mode: "diagnostic",
    skipped: null,
    candidate: cand,
    repairPending: Boolean(state?.pendingAbsorb),
    container: { verdict: containerVerdict, durationSecs: containerSecs, boundSecs: gate?.timeoutSecs ?? PROBE_BOUND_FALLBACK_SECS, attempts, census: containerCensus, logs: attemptsLogs },
    host: { verdict: host.verdict, durationSecs: host.durationSecs, reused: host.reused, census: hostCensus, refusal: host.refusal, why: host.why },
    durations: { containerSecs, hostSecs: host.durationSecs },
    verdicts: { container: containerVerdict, host: host.verdict },
    differential,
    preExisting,
    failing,
    waivers: { available: waivers.length, consumed, refusals },
    budget: { used: budget.used, cap: budget.cap, skipped: budget.skipped },
    baseline: baselinePtr,
    probe: probePtr,
  };
}

export function candidateContainerRecord({ record, cand }) {
  assert(record === null || record === undefined || typeof record === "object", `the container's half of a candidate is the record the probe wrote (${JSON.stringify(record && record.verdicts)}), and anything else would file the candidate under no verdict at all`);
  assert(typeof cand === "object" && cand !== null, `the container's half names the tree it was probed on by ${JSON.stringify(cand && cand.sha)}, and anything else would attribute the verdict to no tree`);
  return {
    ranAt: record.ranAt,
    sha: cand.sha,
    verdict: record.verdicts.container,
    census: record.container.census ?? {},
    failing: probeFailingSteps(record.container.census ?? {}),
    logs: record.container.logs ?? [],
  };
}

export function candidateRedNames(failing) {
  assert(Array.isArray(failing), `the red candidate is named by the steps and buckets that are red (${JSON.stringify(failing)}), and a failing set that is not a list would name none of them in the queue's line and in .sandcastle/`);
  const names = failing.map((f) => `${f.step} (${f.bucket})`);
  assert(names.every((n) => n.length > 0), `every red step is named with the bucket it was red in, and ${JSON.stringify(names)} would name a step the operator cannot find in the differential`);
  return names.join(", ");
}

export function declareCandidateRed({ root, cand, record, failing, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, state, turn }) {
  assert(typeof root === "string" && root.length > 0, `the red candidate is declared on the entry tree at ${JSON.stringify(root)} and written to .sandcastle/${DECLARED_RED_FILE} there, and an empty one would declare the landing candidate red against no tree at all`);
  assert(state === null || state === undefined || typeof state === "object", `the night carries the declared red forward between candidates (${JSON.stringify(state && state.declaredRed)}), and anything else would drop what the earlier candidates already proved red`);
  const fresh = declaredRedBaseline(root, { ...candidateContainerRecord({ record, cand }), hostCensus: record.host?.census ?? {} });
  const prior = state?.declaredRed ?? null;
  const declared = {
    ...fresh,
    steps: [...new Set([...(prior?.steps ?? []), ...fresh.steps])].sort(),
    tests: [...new Set([...(prior?.tests ?? []), ...fresh.tests])].sort(),
  };
  const file = writeDeclaredRed(root, declared, { issueNumber: null, firstFailure: candidateRedNames(failing), source: "landing candidate" });
  state.declaredRed = declared;
  errOut.write(
    `AFK queue: the landing candidate is red on the entry tree (${candidateRedNames(failing)}) — this is noted, not a reason to stop: the night's sessions start, and a landing is refused only when the container's failing set grows beyond { steps: [${declared.steps.join(", ")}], tests: [${declared.tests.join(", ")}] } (.sandcastle/${DECLARED_RED_FILE}). Only a NEW failure may not publish.\n`,
  );
  if (turn?.syncArgs) {
    turn.syncArgs.declaredRed = {
      baseline: declared,
      check: declaredRedCheck({ root, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, baseline: declared }),
    };
  }
  return { ...declared, file, source: "landing candidate" };
}
