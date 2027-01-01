import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runBounded } from "../afksync.mjs";
import { classifyBaselineAttempt, failedLabel } from "./afkq-baselineparse.mjs";
import { rangeEnv, resolveBaselineRange } from "./afkq-baselinerange.mjs";
import { baselineLine, clearOverrunStreak, handleBaselineOverrun, writeRecordFile } from "./afkq-baselinerecord.mjs";
import { BASELINE_RECORD, BASELINE_TARGET_SECS } from "./afkq-constants.mjs";

export const BASELINE_OVERRUN_RECORD = "host-baseline-overruns.json";

export async function runBaselineAttempt({ root, gate, attempt, stamp, now, range }) {
  assert(Array.isArray(gate.argv), `runBaselineAttempt runs the baseline through the ${JSON.stringify(typeof gate.argv)} command the gate names, bounded at ${gate.timeoutSecs}s`);
  assert(typeof root === "string", `runBaselineAttempt runs that command under ${JSON.stringify(root)} and captures it into .sandcastle/logs`);
  const log = join(".sandcastle", "logs", `baseline-${stamp}-a${attempt}.log`);
  const startedAt = new Date(now()).toISOString();
  const started = now();
  const r = await runBounded({ cwd: root, argv: gate.argv, timeoutSecs: gate.timeoutSecs, logPath: join(root, log), env: { ...process.env, CI: "true", ...rangeEnv(range) } });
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
  assert(gate === undefined || typeof gate === "object", `misconfiguredBaselineVerdict was handed the baseline gate as ${typeof gate}; no gate at all is a misconfiguration, not a green tree`);
  assert(gate === undefined || typeof gate.timeoutSecs === "number", `misconfiguredBaselineVerdict bounds the baseline at ${JSON.stringify(gate?.timeoutSecs)}s, the target it is judged against`);
  if (Array.isArray(gate?.argv) && gate.argv.length > 0 && gate.timeoutSecs > 0) return null;
  return { verdict: "red-suite", kind: "suite", step: null, domain: null, install: null, note: "misconfigured baseline gate", parsed: { census: {}, failing: null, contractFailed: false } };
}

export async function runBaselineAttempts({ root, gate, now, errOut, range }) {
  assert(typeof root === "string", `runBaselineAttempts runs up to two host baselines under ${JSON.stringify(root)} over ${JSON.stringify(range?.headSha)}`);
  assert(typeof errOut.write === "function", `runBaselineAttempts says out loud to ${JSON.stringify(typeof errOut.write)} when a baseline produces no verdict and it retries`);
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
  assert(typeof last === "object", `baselineFailing reads the baseline attempt as ${typeof last} to say which steps failed and which could not run here`);
  assert(typeof last.verdict === "string", `baselineFailing branches on the baseline's ${JSON.stringify(last.verdict)} verdict`);
  if (last.verdict === "green" || last.verdict === "unknown") return null;
  if (last.verdict !== "red-suite") return { step: last.step ?? null, domain: last.domain, install: last.install, actor: last.actor ?? "host" };
  const steps = last.steps ?? [];
  const census = last.parsed?.census;
  const suitePassed = census?.suite?.outcome === "pass";
  const label = failedLabel({ domain: last.domain, steps, suitePassed });
  return { step: last.step ?? null, steps, domain: last.domain, findings: last.parsed?.findings ?? {}, label, install: last.install, actor: last.actor ?? "host" };
}

function parsedRecordFields(last) {
  assert(typeof last === "object", `parsedRecordFields keeps the baseline's parsed ${typeof last.parsed} census and step timings in the record`);
  assert(last.parsed === undefined || typeof last.parsed === "object", `parsedRecordFields read the baseline's parsed output as ${typeof last.parsed}`);
  const parsed = last.parsed;
  return { census: parsed?.census ?? {}, stepSecs: parsed?.stepSecs ?? {} };
}

export function baselineRecord({ sha, targetSecs, now, attempts, last, overTarget, failing, range }) {
  assert(Array.isArray(attempts), `baselineRecord logs one entry per ${typeof attempts} baseline run, so the record says how many tries the tree took`);
  assert(typeof targetSecs === "number", `baselineRecord judges the baseline's ${JSON.stringify(last.durationSecs)}s against the ${JSON.stringify(targetSecs)}s target`);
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
  assert(typeof last === "object", `capabilityRefusalDetail says which side ${JSON.stringify(last.actor)} could not run the step`);
  assert(last.actor === undefined || typeof last.actor === "string", `capabilityRefusalDetail read the failing side as ${JSON.stringify(last.actor)}`);
  return `${last.actor === "container" ? "container · " : ""}${failing?.step ?? "a step"} cannot run here: ${last.install ?? "unparsed"}`;
}

export function suiteRefusalDetail(last, failing) {
  assert(typeof last === "object", `suiteRefusalDetail quotes the suite failure the baseline parsed out of ${JSON.stringify(typeof last.parsed)}`);
  assert(failing === null || typeof failing === "object", `suiteRefusalDetail was handed the failing set as ${typeof failing}`);
  return `failed: ${failing?.label ?? failedLabel({ domain: failing?.domain, steps: failing?.steps })}${last.note ? ` (${last.note})` : ""}`;
}

export function noVerdictRefusalDetail(last, retried) {
  assert(typeof last === "object", `noVerdictRefusalDetail says the baseline produced no verdict at all, off ${JSON.stringify(typeof last.parsed)}`);
  assert(typeof retried === "boolean", `noVerdictRefusalDetail says whether the launch retried: ${JSON.stringify(retried)}`);
  return `no verdict${retried ? " after one retry" : ""} (${last.note ?? "killed or timed out"})`;
}

export function baselineRefusalDetail(last, failing, retried) {
  assert(typeof last === "object", `baselineRefusalDetail picks the refusal's words from the baseline's ${JSON.stringify(last.verdict)} verdict`);
  assert(failing === null || typeof failing === "object", `baselineRefusalDetail was handed the failing set as ${typeof failing}`);
  if (last.verdict === "red-capability") return capabilityRefusalDetail(last, failing);
  if (last.verdict === "red-suite") return suiteRefusalDetail(last, failing);
  return noVerdictRefusalDetail(last, retried);
}

export function baselineRefusal({ last, failing, sha, attempts, retried }) {
  assert(typeof sha === "string", `baselineRefusal refuses the night at ${JSON.stringify(String(sha).slice(0, 12))}, the tree the baseline judged`);
  assert(Array.isArray(attempts), `baselineRefusal points at the last of the ${typeof attempts} captured logs as the evidence`);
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
  assert(typeof root === "string", `runHostBaseline judges the tree under ${JSON.stringify(root)} before any ticket session starts on it`);
  assert(typeof gh === "function", `runHostBaseline files the baseline-overrun issue through ${JSON.stringify(typeof gh)} when two baselines run long`);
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
  if (!overTarget) clearOverrunStreak(root, overrunPath);
  const failing = baselineFailing(last);
  const retried = attempts.length > 1;
  const record = baselineRecord({ sha, targetSecs, now, attempts, last, overTarget, failing, range });
  writeRecordFile(recordPath, record);
  errOut.write(`${baselineLine({ sha, verdict: last.verdict, durationSecs: record.durationSecs, failing, note: last.note, retried })}\n`);
  if (overTarget) await handleBaselineOverrun({ root, path: overrunPath, gh, record, targetSecs, errOut });
  if (last.verdict === "green") {
    for (const a of attempts) rmSync(join(root, a.log), { force: true });
    return { refusal: null, record };
  }
  return { ...baselineRefusal({ last, failing, sha, attempts, retried }), record };
}
