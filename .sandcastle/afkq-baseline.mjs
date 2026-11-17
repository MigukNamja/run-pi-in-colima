import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runBounded } from "./afksync.mjs";
import { gitOut } from "./afkgit.mjs";
import { classifyBaselineAttempt } from "./afkq-baselineparse.mjs";
import { baselineLine, clearOverrunStreak, handleBaselineOverrun, writeRecordFile } from "./afkq-baselinerecord.mjs";
import { BASELINE_RECORD, BASELINE_TARGET_SECS } from "./afkq-constants.mjs";

export const BASELINE_OVERRUN_RECORD = "host-baseline-overruns.json";

export async function runBaselineAttempt({ root, gate, attempt, stamp, now }) {
  const log = join(".sandcastle", "logs", `baseline-${stamp}-a${attempt}.log`);
  const startedAt = new Date(now()).toISOString();
  const started = now();
  const r = await runBounded(root, gate.argv, gate.timeoutSecs, join(root, log), { ...process.env, CI: "true" });
  const durationSecs = Math.round((now() - started) / 1000);
  let output = "";
  try {
    output = readFileSync(join(root, log), "utf8");
  } catch {}
  return { log, startedAt, finishedAt: new Date(now()).toISOString(), durationSecs, status: r.status, timedOut: r.timedOut, error: r.error, output };
}

export function misconfiguredBaselineVerdict(gate) {
  if (Array.isArray(gate?.argv) && gate.argv.length > 0 && gate.timeoutSecs > 0) return null;
  return { verdict: "red-suite", kind: "suite", step: null, domain: null, install: null, note: "misconfigured baseline gate", parsed: { census: {}, failing: null, contractFailed: false } };
}

export async function runBaselineAttempts({ root, gate, now, errOut }) {
  const attempts = [];
  let last = null;
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  for (let attempt = 1; attempt <= 2; attempt++) {
    const a = await runBaselineAttempt({ root, gate, attempt, stamp, now });
    const cls = classifyBaselineAttempt(a);
    attempts.push({ verdict: cls.verdict, durationSecs: a.durationSecs, startedAt: a.startedAt, finishedAt: a.finishedAt, log: a.log });
    last = { ...cls, durationSecs: a.durationSecs };
    if (cls.verdict !== "unknown" || attempt === 2) break;
    errOut.write(`AFK queue: the host baseline could not produce a verdict (unknown: ${cls.note ?? "no cause named"}) — retrying once.\n`);
  }
  return { attempts, last };
}

export function baselineFailing(last) {
  if (last.verdict === "green" || last.verdict === "unknown") return null;
  return { step: last.step ?? (last.verdict === "red-suite" ? "suite" : null), domain: last.domain, install: last.install, actor: last.actor ?? "host" };
}

export function baselineRecord({ sha, targetSecs, now, attempts, last, overTarget, failing }) {
  return {
    ranAt: attempts[0]?.startedAt ?? new Date(now()).toISOString(),
    sha,
    verdict: last.verdict,
    durationSecs: last.durationSecs ?? 0,
    targetSecs,
    overTarget,
    attempts,
    failing,
    note: last.note ?? null,
    census: last.parsed?.census ?? {},
    logs: last.verdict === "green" ? [] : attempts.map((a) => a.log),
  };
}

export function capabilityRefusalDetail(last, failing) {
  return `${last.actor === "container" ? "container · " : ""}${failing?.step ?? "a step"} cannot run here: ${last.install ?? "unparsed"}`;
}

export function suiteRefusalDetail(last, failing) {
  return `failed: ${failing?.domain ?? "suite"}${last.note ? ` (${last.note})` : ""}`;
}

export function noVerdictRefusalDetail(last, retried) {
  return `no verdict${retried ? " after one retry" : ""} (${last.note ?? "killed or timed out"})`;
}

export function baselineRefusalDetail(last, failing, retried) {
  if (last.verdict === "red-capability") return capabilityRefusalDetail(last, failing);
  if (last.verdict === "red-suite") return suiteRefusalDetail(last, failing);
  return noVerdictRefusalDetail(last, retried);
}

export function baselineRefusal({ last, failing, sha, attempts, retried }) {
  const detail = baselineRefusalDetail(last, failing, retried);
  return {
    refusal: {
      kind: last.kind,
      detail: `host baseline ${last.verdict} at ${sha.slice(0, 12)}: ${detail} — captured output: ${attempts.at(-1)?.log ?? "(none)"}; record: .sandcastle/${BASELINE_RECORD}`,
    },
    stopReason: `host baseline ${last.verdict}${last.verdict === "unknown" ? " — treated as red" : ""} — no ticket session starts until the repair path has run`,
  };
}

export async function runHostBaseline({ root, gate, gh, now, errOut }) {
  const recordPath = join(root, ".sandcastle", BASELINE_RECORD);
  const overrunPath = join(root, ".sandcastle", BASELINE_OVERRUN_RECORD);
  mkdirSync(join(root, ".sandcastle", "logs"), { recursive: true });
  const sha = gitOut(["rev-parse", "HEAD"], root) ?? "unknown";
  const misconfigured = misconfiguredBaselineVerdict(gate);
  const { attempts, last } = misconfigured
    ? { attempts: [], last: misconfigured }
    : await runBaselineAttempts({ root, gate, now, errOut });
  const targetSecs = gate?.targetSecs ?? BASELINE_TARGET_SECS;
  const overTarget = attempts.length > 0 && last.durationSecs > targetSecs;
  if (!overTarget) clearOverrunStreak(overrunPath);
  const failing = baselineFailing(last);
  const retried = attempts.length > 1;
  const record = baselineRecord({ sha, targetSecs, now, attempts, last, overTarget, failing });
  writeRecordFile(recordPath, record);
  errOut.write(`${baselineLine({ sha, verdict: last.verdict, durationSecs: record.durationSecs, failing, note: last.note, retried })}\n`);
  if (overTarget) await handleBaselineOverrun({ path: overrunPath, gh, record, targetSecs, errOut });
  if (last.verdict === "green") {
    for (const a of attempts) rmSync(join(root, a.log), { force: true });
    return { refusal: null, record };
  }
  return { ...baselineRefusal({ last, failing, sha, attempts, retried }), record };
}
