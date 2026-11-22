import { parseBaselineOutput } from "./afkq-baselineparse.mjs";
import { DECLARED_RED_FILE, PROBE_BOUND_FALLBACK_SECS } from "./afkq-constants.mjs";
import { declaredRedBaseline, declaredRedCheck, writeDeclaredRed } from "./afkq-declaredred.mjs";
import { failingOutcome, probeFailingSteps } from "./afkq-probeverdict.mjs";

export function candidateHostCensus({ host, containerCensus, hostTranscript }) {
  if (host.reused) return Object.fromEntries(Object.keys(containerCensus).map((s) => [s, { outcome: "pass" }]));
  if (hostTranscript) return parseBaselineOutput(hostTranscript).census ?? {};
  return null;
}

export function candidateFailures({ differential, launchFailedSteps, hostVerdict }) {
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
  return new Set(
    [...Object.entries(baseline?.record?.census ?? {}), ...Object.entries(probe?.record?.census ?? {})]
      .filter(([, v]) => failingOutcome(v.outcome))
      .map(([s]) => s),
  );
}

export function skippedCandidateRecord({ sel, state, budget, baselinePtr, probePtr, now }) {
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
  return failing.map((f) => `${f.step} (${f.bucket})`).join(", ");
}

export function declareCandidateRed({ root, cand, record, failing, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, state, turn }) {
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
