import assert from "node:assert/strict";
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
  assert(typeof root === "string" && root.length > 0, `probeWaiverReport reads the night's waiver file under ${JSON.stringify(root)} and checks it against the host baseline's census`);
  const text = waiverFileText(root);
  const read = text === null ? { waivers: [], refusals: [] } : parseWaivers(text, { nowMs: now() });
  const hostCheck = probeHostWaiverRefusals(read.waivers, hostCensus);
  assert(Array.isArray(hostCheck.waivers), `probeWaiverReport got the host check's waivers back as ${typeof hostCheck.waivers}; the probe's verdict is scored against the ones that survived`);
  const allRefusals = [...read.refusals, ...hostCheck.refusals];
  if (allRefusals.length > 0) {
    errOut.write(`AFK queue: the waiver file refused ${allRefusals.length} entr${allRefusals.length === 1 ? "y" : "ies"}: ${allRefusals.map((r) => `${r.step ?? `#${r.index}`} (${r.why})`).join("; ")} — refused waivers are not honored; the steps' failures count.\n`);
  }
  return { waivers: hostCheck.waivers, allRefusals };
}

export async function probeAttemptRecords({ misconfigured, ...args }) {
  assert(misconfigured === null || typeof misconfigured === "object", `probeAttemptRecords was told the probe gate is misconfigured as ${typeof misconfigured}; a misconfigured gate runs no attempt at all`);
  assert(typeof args.root === "string" && args.root.length > 0, `probeAttemptRecords ran the container probe under ${JSON.stringify(args.root)}, writing each attempt's capture into its .sandcastle/logs`);
  if (misconfigured) return { attempts: [], last: misconfigured };
  return await runProbeAttempts(args);
}

export function probeRecord({ now, sha, gate, attempts, last, verdict, hostCensus, census, differential, waivers, consumed, allRefusals, unwaivered, baseline }) {
  assert(Array.isArray(attempts), `probeRecord logs one line per attempt from the ${typeof attempts} the probe ran; the record is the container's claim about the tree`);
  assert(typeof sha === "string" && sha.length > 0, `probeRecord attributes the container's verdict to ${JSON.stringify(sha)}, the tree the probe ran on`);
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

export function publishProbeRecord({ recordPath, outboxDir, record, sha, last, retried, errOut }) {
  assert(typeof recordPath === "string" && recordPath.length > 0, `publishProbeRecord writes the probe's record to ${JSON.stringify(recordPath)} and its artifact beside it; the outbox is what the launch reads back`);
  assert(typeof outboxDir === "string" && outboxDir.length > 0, `publishProbeRecord writes the probe's artifact into ${JSON.stringify(outboxDir)}, and an outbox that is not a named directory would put the artifact the launch reads back nowhere it collects`);
  assert(typeof record.verdict === "string", `publishProbeRecord printed a ${JSON.stringify(record.verdict)} verdict on one line; a record without a verdict says nothing about the container`);
  writeRecordFile(recordPath, record);
  writeFileSync(join(outboxDir, PROBE_ARTIFACT), probeArtifact({ sha, record }));
  errOut.write(`${probeLine({ sha, verdict: record.verdict, durationSecs: record.durationSecs, consumed: record.waivers.consumed, unwaivered: record.failing, retried, note: last?.note })}\n`);
}

export async function runContainerProbe({ root, sandbox, hooks, gate, createSandbox, baseline, now, errOut, outboxDir, baseSha = null, checkOnly = false }) {
  assert(typeof outboxDir === "string" && outboxDir.length > 0, `runContainerProbe puts the probe's artifact in ${JSON.stringify(outboxDir)} and its logs under ${JSON.stringify(root)}; both are what the boundary collects`);
  assert(gate === null || typeof gate === "object", `runContainerProbe ran the container probe under the ${typeof gate} gate it was handed; the gate names the sandbox command and its bound`);
  const recordPath = join(root, ".sandcastle", PROBE_RECORD);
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
  if (!checkOnly) publishProbeRecord({ recordPath, outboxDir, record, sha, last, retried, errOut });
  if (verdict === "green" || verdict === "green-modulo-waivers") return { refusal: null, record };
  return probeRefusal({ verdict, last, unwaivered, differential, sha, attempts, retried, record });
}
