import { hostToolGap } from "../afksync.mjs";
import { BASELINE_TARGET_SECS } from "./afkq-constants.mjs";
import { boundedFindings, failedLabel, failingStepNames } from "./afkq-baselinerange.mjs";

export const BASELINE_BOUND_FALLBACK_SECS = 600;

export const BASELINE_STEP_HEADER = /^== ([a-z-]+)[ \t]*$/;

export const BASELINE_VERDICT_LINE = /^[ \t]*(PASS|FAIL|SKIP)[ \t]+(\S+)(?:[ \t]+—[ \t]*(.*))?[ \t]*$/;

export const BASELINE_TOOK_LINE = /^[ \t]*took ([a-z-]+) (\d+)s[ \t]*$/;

export const BASELINE_CONTRACT_LINE = /^[ \t]*contract group:[ \t]*(PASS|FAIL)[ \t]+—/;

export const CANNOT_RUN_LINE = /the step cannot run here:[ \t]*(install .*)$/;

export const CONTAINER_CANARY_STEP = "canary";

export function defaultBaselineGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_TEST_TIMEOUT_SECS ?? "", 10);
  return {
    argv: ["npm", "run", "verify", "--", "--all", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : BASELINE_BOUND_FALLBACK_SECS,
    targetSecs: BASELINE_TARGET_SECS,
  };
}

export function baselineLineState() {
  return { census: {}, headers: new Set(), reds: [], failures: [], stepLines: {}, current: null, contractFailed: false, stepSecs: {} };
}

export function applyBaselineHeader(st, header) {
  st.current = header[1];
  st.headers.add(st.current);
  if (!st.census[st.current]) st.census[st.current] = { outcome: "not-run", install: null };
}

export function applyBaselineVerdict(st, match) {
  const mark = match[1].toLowerCase();
  const name = match[2];
  const reason = match[3] ?? "";
  if (st.current !== null && name === st.current) {
    const gap = CANNOT_RUN_LINE.exec(reason);
    st.census[name] = gap ? { outcome: "capability", install: gap[1].trim() } : { outcome: mark, install: null };
    return;
  }
  if (mark === "fail" && !CANNOT_RUN_LINE.test(reason)) {
    st.reds.push(name);
    st.failures.push({ name, reason: reason.trim() });
  }
}

export function applyBaselineLine(st, raw) {
  const header = BASELINE_STEP_HEADER.exec(raw);
  if (header) return applyBaselineHeader(st, header);
  const took = BASELINE_TOOK_LINE.exec(raw);
  if (took) {
    st.stepSecs[took[1]] = Number(took[2]);
    return;
  }
  const verdict = BASELINE_VERDICT_LINE.exec(raw);
  if (verdict) return applyBaselineVerdict(st, verdict);
  const contract = BASELINE_CONTRACT_LINE.exec(raw);
  if (contract) {
    if (contract[1] === "FAIL") st.contractFailed = true;
    return;
  }
  if (st.current !== null && raw.trim()) (st.stepLines[st.current] ??= []).push(raw.trim());
}

export function baselineFindings(st) {
  const findings = {};
  for (const [step, v] of Object.entries(st.census)) {
    if (v.outcome === "fail" && step !== "suite" && st.stepLines[step]?.length) findings[step] = boundedFindings(st.stepLines[step]);
  }
  return findings;
}

export function parseBaselineOutput(output) {
  const st = baselineLineState();
  for (const raw of String(output ?? "").split("\n")) applyBaselineLine(st, raw);
  const { census, headers, reds, failures, contractFailed, stepSecs } = st;
  return { census, failing: reds.find((name) => !headers.has(name)) ?? null, contractFailed, failures, stepSecs, findings: baselineFindings(st) };
}

export { failedLabel, failingStepNames };

export function capabilityActor(step) {
  return step === CONTAINER_CANARY_STEP ? "container" : "host";
}

export function greenClassification(parsed) {
  return { verdict: "green", kind: null, step: null, domain: null, install: null, actor: "host", note: null, parsed };
}

export function capabilityClassification(parsed, gap) {
  const step = Object.keys(parsed.census).find((k) => parsed.census[k].outcome === "capability") ?? null;
  return { verdict: "red-capability", kind: "capability", step, domain: null, install: gap, actor: capabilityActor(step), note: null, parsed };
}

export function unknownClassification({ status, timedOut, error, parsed }) {
  return { verdict: "unknown", kind: "unknown", step: null, domain: null, install: null, actor: "host", note: timedOut ? "killed at the bound" : error ?? `exit ${status}`, parsed };
}

export function suiteClassification(parsed) {
  const steps = failingStepNames(parsed);
  return { verdict: "red-suite", kind: "suite", step: steps[0] ?? null, steps, domain: parsed.failing ?? (parsed.contractFailed ? "contract group" : null), install: null, actor: "host", note: null, parsed };
}

export function classifyBaselineAttempt({ status, timedOut, error, output }) {
  const parsed = parseBaselineOutput(output);
  const gap = hostToolGap(output);
  if (status === 0) return greenClassification(parsed);
  if (gap) return capabilityClassification(parsed, gap);
  if (timedOut || error || status === -1) return unknownClassification({ status, timedOut, error, parsed });
  return suiteClassification(parsed);
}
