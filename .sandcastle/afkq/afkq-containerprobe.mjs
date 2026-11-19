import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "../afkgit.mjs";
import { writeRecordFile } from "./afkq-baselinerecord.mjs";
import { BASELINE_RECORD, PROBE_ARTIFACT, PROBE_BOUND_FALLBACK_SECS, PROBE_RECORD } from "./afkq-constants.mjs";
import { probeArtifact, probeLine } from "./afkq-probeartifact.mjs";
import { probeRefusal, runProbeAttempts } from "./afkq-proberefusal.mjs";
import { misconfiguredProbeVerdict, probeDifferential, probeVerdict } from "./afkq-probeverdict.mjs";
import { parseWaivers, probeHostWaiverRefusals, waiverFileText } from "./afkq-waivers.mjs";

export function probeWaiverReport({ root, now, hostCensus, errOut }) {
  const text = waiverFileText(root);
  const read = text === null ? { waivers: [], refusals: [] } : parseWaivers(text, { nowMs: now() });
  const hostCheck = probeHostWaiverRefusals(read.waivers, hostCensus);
  const allRefusals = [...read.refusals, ...hostCheck.refusals];
  if (allRefusals.length > 0) {
    errOut.write(`AFK queue: the waiver file refused ${allRefusals.length} entr${allRefusals.length === 1 ? "y" : "ies"}: ${allRefusals.map((r) => `${r.step ?? `#${r.index}`} (${r.why})`).join("; ")} — refused waivers are not honored; the steps' failures count.\n`);
  }
  return { waivers: hostCheck.waivers, allRefusals };
}

export async function probeAttemptRecords({ misconfigured, ...args }) {
  if (misconfigured) return { attempts: [], last: misconfigured };
  return await runProbeAttempts(args);
}

export function probeRecord({ now, sha, gate, attempts, last, verdict, hostCensus, census, differential, waivers, consumed, allRefusals, unwaivered, baseline }) {
  return {
    ranAt: attempts[0]?.startedAt ?? new Date(now()).toISOString(),
    sha,
    verdict,
    durationSecs: last?.durationSecs ?? 0,
    boundSecs: gate?.timeoutSecs ?? PROBE_BOUND_FALLBACK_SECS,
    attempts,
    census,
    hostCensus,
    differential,
    waivers: { available: waivers.length, consumed, refusals: allRefusals },
    failing: unwaivered,
    baseline: baseline?.record
      ? { verdict: baseline.record.verdict, durationSecs: baseline.record.durationSecs, record: `.sandcastle/${BASELINE_RECORD}` }
      : null,
    logs: attempts.map((a) => a.log),
  };
}

export function publishProbeRecord({ recordPath, artifactPath, record, sha, last, retried, errOut }) {
  writeRecordFile(recordPath, record);
  writeFileSync(artifactPath, probeArtifact({ sha, record }));
  errOut.write(`${probeLine({ sha, verdict: record.verdict, durationSecs: record.durationSecs, consumed: record.waivers.consumed, unwaivered: record.failing, retried, note: last?.note })}\n`);
}

export async function runContainerProbe({ root, sandbox, hooks, gate, createSandbox, baseline, now, errOut, outboxDir, baseSha = null, checkOnly = false }) {
  const recordPath = join(root, ".sandcastle", PROBE_RECORD);
  const artifactPath = join(outboxDir, PROBE_ARTIFACT);
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  mkdirSync(outboxDir, { recursive: true });
  const sha = baseSha ?? gitOut(["rev-parse", "HEAD"], root) ?? "unknown";
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  const misconfigured = misconfiguredProbeVerdict(gate);
  const hostCensus = baseline?.record?.census ?? {};
  const { waivers, allRefusals } = probeWaiverReport({ root, now, hostCensus, errOut });
  const { attempts, last } = await probeAttemptRecords({ misconfigured, root, gate, sandbox, hooks, createSandbox, sha, stamp, now, errOut });
  const { verdict, consumed, unwaivered } = probeVerdict({ classification: last, waivers });
  const census = last?.parsed?.census ?? {};
  const differential = probeDifferential(hostCensus, census);
  const retried = attempts.length > 1;
  const record = probeRecord({
    now,
    sha,
    gate,
    attempts,
    last,
    verdict,
    hostCensus,
    census,
    differential,
    waivers,
    consumed,
    allRefusals,
    unwaivered,
    baseline,
  });
  if (!checkOnly) publishProbeRecord({ recordPath, artifactPath, record, sha, last, retried, errOut });
  if (verdict === "green" || verdict === "green-modulo-waivers") return { refusal: null, record };
  return probeRefusal({ verdict, last, unwaivered, differential, sha, attempts, retried, record });
}
