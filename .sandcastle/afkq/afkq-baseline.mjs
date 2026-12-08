import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runBounded } from "../afksync.mjs";
import { classifyBaselineAttempt, failedLabel } from "./afkq-baselineparse.mjs";
import { rangeEnv, resolveBaselineRange } from "./afkq-baselinerange.mjs";
import { baselineLine, clearOverrunStreak, handleBaselineOverrun, writeRecordFile } from "./afkq-baselinerecord.mjs";
import { BASELINE_RECORD, BASELINE_TARGET_SECS } from "./afkq-constants.mjs";

export const BASELINE_OVERRUN_RECORD = "host-baseline-overruns.json";

export async function runBaselineAttempt({ root, gate, attempt, stamp, now, range }) {
  const log = join(".sandcastle", "logs", `baseline-${stamp}-a${attempt}.log`);
  const startedAt = new Date(now()).toISOString();
  const started = now();
  const r = await runBounded(root, gate.argv, gate.timeoutSecs, join(root, log), { ...process.env, CI: "true", ...rangeEnv(range) });
  const durationSecs = Math.round((now() - started) / 1000);
  let output = "";
  try {
    output = readFileSync(join(root, log), "utf8");
  } catch (e) {
    if (e?.code !== "ENOENT") throw e;
  }
  return { log, startedAt, finishedAt: new Date(now()).toISOString(), durationSecs, status: r.status, timedOut: r.timedOut, error: r.error, output };
}

export function misconfiguredBaselineVerdict(gate) {
  if (Array.isArray(gate?.argv) && gate.argv.length > 0 && gate.timeoutSecs > 0) return null;
  return { verdict: "red-suite", kind: "suite", step: null, domain: null, install: null, note: "misconfigured baseline gate", parsed: { census: {}, failing: null, contractFailed: false } };
}

export async function runBaselineAttempts({ root, gate, now, errOut, range }) {
  const attempts = [];
  let last = null;
  const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
  for (let attempt = 1; attempt <= 2; attempt++) {
    const a = await runBaselineAttempt({ root, gate, attempt, stamp, now, range });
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
  if (last.verdict !== "red-suite") return { step: last.step ?? null, domain: last.domain, install: last.install, actor: last.actor ?? "host" };
  const steps = last.steps ?? [];
  const suitePassed = last.parsed?.census?.suite?.outcome === "pass";
  const label = failedLabel({ domain: last.domain, steps, suitePassed });
  return { step: last.step ?? null, steps, domain: last.domain, findings: last.parsed?.findings ?? {}, label, install: last.install, actor: last.actor ?? "host" };
}

function parsedRecordFields(last) {
  const parsed = last.parsed;
  return { census: parsed?.census ?? {}, stepSecs: parsed?.stepSecs ?? {} };
}

export function baselineRecord({ sha, targetSecs, now, attempts, last, overTarget, failing, range }) {
  return {
    ranAt: attempts[0]?.startedAt ?? new Date(now()).toISOString(),
    sha,
    baseSha: range?.baseSha ?? null,
    headSha: range?.headSha ?? null,
    lastGreenSha: last.verdict === "green" ? sha : range?.lastGreenSha ?? null,
    verdict: last.verdict,
    durationSecs: last.durationSecs ?? 0,
    targetSecs,
    overTarget,
    attempts,
    failing,
    note: last.note ?? null,
    ...parsedRecordFields(last),
    logs: last.verdict === "green" ? [] : attempts.map((a) => a.log),
  };
}

export function capabilityRefusalDetail(last, failing) {
  return `${last.actor === "container" ? "container · " : ""}${failing?.step ?? "a step"} cannot run here: ${last.install ?? "unparsed"}`;
}

export function suiteRefusalDetail(last, failing) {
  return `failed: ${failing?.label ?? failedLabel({ domain: failing?.domain, steps: failing?.steps })}${last.note ? ` (${last.note})` : ""}`;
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
  const range = resolveBaselineRange(root);
  const sha = range.headSha;
  const misconfigured = misconfiguredBaselineVerdict(gate);
  const { attempts, last } = misconfigured
    ? { attempts: [], last: misconfigured }
    : await runBaselineAttempts({ root, gate, now, errOut, range });
  const targetSecs = gate?.targetSecs ?? BASELINE_TARGET_SECS;
  const overTarget = attempts.length > 0 && last.durationSecs > targetSecs;
  if (!overTarget) clearOverrunStreak(overrunPath);
  const failing = baselineFailing(last);
  const retried = attempts.length > 1;
  const record = baselineRecord({ sha, targetSecs, now, attempts, last, overTarget, failing, range });
  writeRecordFile(recordPath, record);
  errOut.write(`${baselineLine({ sha, verdict: last.verdict, durationSecs: record.durationSecs, failing, note: last.note, retried })}\n`);
  if (overTarget) await handleBaselineOverrun({ path: overrunPath, gh, record, targetSecs, errOut });
  if (last.verdict === "green") {
    for (const a of attempts) rmSync(join(root, a.log), { force: true });
    return { refusal: null, record };
  }
  return { ...baselineRefusal({ last, failing, sha, attempts, retried }), record };
}
