import { workReachedBoundary } from "../afkoutcome.mjs";
import { PROBE_ARTIFACT, PROBE_RECORD } from "./afkq-constants.mjs";
import { fileDedicatedRepairIssue, runRepairSessionAndSync } from "./afkq-mainred.mjs";
import { buildProbeRedRepairPrompt, probeRedEvidence, probeRedFailingSteps, probeRedIssueBody, probeRedRefusalComment, probeRedTitle } from "./afkq-probered-evidence.mjs";
import { strandedCommitsSinceLastBoundary } from "./afkq-setup.mjs";

export const PROBE_RED_LABEL = "ready-for-agent";

export function landedProbeRedRepair({ sync, summary, state, issueNumber }) {
  if ((sync.commits ?? 1) > 0) summary.landed++;
  state.pendingAbsorb = false;
  state.lastRefusal = null;
  return { ok: true, issueNumber };
}

export async function refusedProbeRedRepair({ gh, errOut, issueNumber, sync, summary, probe }) {
  summary.failed++;
  try {
    await gh(["issue", "comment", String(issueNumber), "--body", probeRedRefusalComment({ sync, probe })]);
  } catch (e) {
    errOut.write(`AFK queue: posting the probe-red refusal to issue #${issueNumber} failed (${e?.message ?? e}) — the probe record and its captured output remain the evidence.\n`);
  }
  return {
    ok: false,
    issueNumber,
    stopReason: sync.outcome === "refused"
      ? `probe-red repair refused (${sync.kind ?? "unknown"}) — nothing published; the refusal is on issue #${issueNumber}`
      : `probe-red repair produced nothing — the container is still red; the evidence is on issue #${issueNumber}`,
  };
}

export async function runProbeRedRepair({ root, gh, turn, state, summary, errOut, out, probe, humanOnly = true }) {
  const record = probe.record;
  const evidence = probeRedEvidence(root, record, humanOnly);
  const issueNumber = await fileDedicatedRepairIssue({
    gh,
    errOut,
    what: "probe-red",
    title: probeRedTitle(record),
    body: probeRedIssueBody({ sha: record.sha, record, evidence }),
    label: PROBE_RED_LABEL,
    evidenceLine: `the probe record and its captured output remain the evidence (.sandcastle/${PROBE_RECORD}, .sandcastle/outbox/${PROBE_ARTIFACT})`,
  });
  if (!Number.isFinite(issueNumber)) return { ok: false, stopReason: probe.stopReason };
  errOut.write(`AFK queue: the container probe is red (${probeRedFailingSteps(record).join(", ") || "suite"}) — filed repair issue #${issueNumber} and buying the invocation's one probe-red repair run; the container is re-probed once the repair lands.\n`);
  if (record?.verdict === "red") state.tried.add(issueNumber);
  const prompt = `${buildProbeRedRepairPrompt({ issueNumber, evidence, humanOnly, recentCommits: strandedCommitsSinceLastBoundary(root) })}\n\n${turn.promptTemplate}`;
  const sync = await runRepairSessionAndSync({ root, gh, turn, errOut, out, issueNumber, prompt, what: "probe-red" });
  if (workReachedBoundary(sync)) return landedProbeRedRepair({ sync, summary, state, issueNumber });
  return await refusedProbeRedRepair({ gh, errOut, issueNumber, sync, summary, probe });
}
