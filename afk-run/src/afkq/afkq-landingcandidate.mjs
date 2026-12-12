import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeRecordFile } from "./afkq-baselinerecord.mjs";
import { candidateArtifact, candidateRefusal } from "./afkq-candidateartifact.mjs";
import { candidateFailures, candidateHostCensus, candidateRecord, declareCandidateRed, launchFailedSteps, skippedCandidateRecord } from "./afkq-candidaterecord.mjs";
import { candidateWaivers, runCandidateContainer, runCandidateHostPhase } from "./afkq-candidaterun.mjs";
import { candidateDifferential, candidateLine, selectLandingCandidate } from "./afkq-candidateselect.mjs";
import { BASELINE_RECORD, CANDIDATE_ARTIFACT, CANDIDATE_RECORD, PROBE_RECORD } from "./afkq-constants.mjs";
import { probeVerdict } from "./afkq-probeverdict.mjs";

export const CANDIDATE_BUDGET_CAP = 3;

function writeSkippedCandidate({ sel, state, budget, baselinePtr, probePtr, now, root, outboxDir, errOut }) {
  assert(typeof sel?.why === "string" && sel.why !== "", `writeSkippedCandidate records the skip as skipped.why and prints it as \`no landing candidate — ${sel?.why}\`, and the selection carried ${JSON.stringify(sel?.why)} — a record and a banner that say the candidate was skipped and never say why`);
  assert(typeof root === "string" && root !== "", `writeSkippedCandidate joins root onto .sandcastle/landing-candidate.json and writes the record there for candidatePhaseFacts to read back, and it was handed ${typeof root} — the skip would be recorded at a path outside the run's worktree`);
  const record = skippedCandidateRecord({ sel, state, budget, baselinePtr, probePtr, now });
  writeRecordFile(join(root, ".sandcastle", CANDIDATE_RECORD), record);
  writeFileSync(join(outboxDir, CANDIDATE_ARTIFACT), candidateArtifact({ record }));
  errOut.write(`AFK queue: no landing candidate — ${sel.why}; the launch phases already judged the tree the sessions share.\n`);
  return { refusal: null, record };
}

export async function runLandingCandidate({ root, sandbox, hooks, gate, createSandbox, hostGate, baseline, probe, turn, state, now, errOut, outboxDir }) {
  assert(typeof outboxDir === "string", `runLandingCandidate joins outboxDir onto candidate.md and writes the candidate artifact there for the operator to read, and it was handed ${typeof outboxDir} — the artifact would land outside the outbox the night reports from`);
  const recordPath = join(root, ".sandcastle", CANDIDATE_RECORD);
  const artifactPath = join(outboxDir, CANDIDATE_ARTIFACT);
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  mkdirSync(outboxDir, { recursive: true });
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const budget = { used: 0, cap: CANDIDATE_BUDGET_CAP, skipped: [] };
  const baselinePtr = baseline?.record ? { verdict: baseline.record.verdict, record: `.sandcastle/${BASELINE_RECORD}` } : null;
  const probePtr = probe?.record ? { verdict: probe.record.verdict, record: `.sandcastle/${PROBE_RECORD}` } : null;
  const launchFailed = launchFailedSteps({ baseline, probe });
  const sel = selectLandingCandidate(root);
  if (!sel.candidate) return writeSkippedCandidate({ sel, state, budget, baselinePtr, probePtr, now, root, outboxDir, errOut });
  const cand = sel.candidate;
  assert(typeof cand.sha === "string", `runLandingCandidate writes cand into the record, names its sha in the candidate line and hands it to declareCandidateRed, and the selected candidate carries sha ${JSON.stringify(cand.sha)} — a record whose candidate names no commit is a verdict about no tree`);
  const { waivers, refusals } = candidateWaivers({ root, now, baselineCensus: baseline?.record?.census ?? {}, errOut });
  const { attempts, last } = await runCandidateContainer({ root, cand, sandbox, hooks, gate, createSandbox, stamp, budget, now, errOut });
  const { verdict: containerVerdict, consumed } = probeVerdict({ classification: last, waivers });
  const containerCensus = last?.parsed?.census ?? {};
  const containerSecs = last?.durationSecs ?? 0;
  const { host, hostRefusal, hostTranscript } = await runCandidateHostPhase({ root, cand, hostGate, containerVerdict, budget, now, errOut });
  const hostCensus = candidateHostCensus({ host, containerCensus, hostTranscript });
  const differential = candidateDifferential(containerCensus, hostCensus);
  const { preExisting, failing } = candidateFailures({ differential, launchFailedSteps: launchFailed, hostVerdict: host.verdict });
  const record = candidateRecord({
    now,
    attempts,
    cand,
    state,
    containerVerdict,
    containerSecs,
    gate,
    attemptsLogs: attempts.map((a) => a.log),
    containerCensus,
    host,
    hostCensus,
    differential,
    preExisting,
    failing,
    waivers,
    consumed,
    refusals,
    budget,
    baselinePtr,
    probePtr,
  });
  writeRecordFile(recordPath, record);
  writeFileSync(artifactPath, candidateArtifact({ record }));
  errOut.write(
    `${candidateLine({ sha: cand.sha, container: containerVerdict, host: host.verdict, containerSecs, hostSecs: host.durationSecs, failed: failing, unverified: containerVerdict === "unknown", reused: host.reused })}\n`,
  );
  if (failing.length === 0) return { refusal: null, record };
  const hostOnly = failing.filter((f) => f.bucket === "host-only" || f.container === "pass");
  if (hostOnly.length > 0) return candidateRefusal({ failing: hostOnly, hostRefusal, sha: cand.sha, attempts, record });
  const declaredRed = declareCandidateRed({ root, cand, record, failing, gate, createSandbox, sandbox, hooks, now, errOut, outboxDir, state, turn });
  return { refusal: null, record, declaredRed };
}
