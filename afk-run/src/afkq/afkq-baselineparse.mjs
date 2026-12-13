import assert from "node:assert/strict";
import { hostToolGap } from "../afksync.mjs";
import { BASELINE_TARGET_SECS } from "./afkq-constants.mjs";
import { boundedFindings, failedLabel, failingStepNames } from "./afkq-baselinerange.mjs";

export const BASELINE_BOUND_FALLBACK_SECS = 900;

export const BASELINE_STEP_HEADER = /^== ([a-z-]+)[ \t]*$/;

export const BASELINE_VERDICT_LINE = /^[ \t]*(PASS|FAIL|SKIP)[ \t]+(\S+)(?:[ \t]+—[ \t]*(.*))?[ \t]*$/;

export const BASELINE_TOOK_LINE = /^[ \t]*took ([a-z-]+) (\d+)s[ \t]*$/;

export const BASELINE_CONTRACT_LINE = /^[ \t]*contract group:[ \t]*(PASS|FAIL)[ \t]+—/;

export const CANNOT_RUN_LINE = /the step cannot run here:[ \t]*(install .*)$/;

export const CONTAINER_CANARY_STEP = "canary";

export function defaultBaselineGate(env = process.env) {
  const n = Number.parseInt(env?.AFK_TEST_TIMEOUT_SECS ?? "", 10);
  const gate = {
    argv: ["npm", "run", "verify", "--", "--all", "--strict"],
    timeoutSecs: Number.isFinite(n) && n > 0 ? n : BASELINE_BOUND_FALLBACK_SECS,
    targetSecs: BASELINE_TARGET_SECS,
  };
  assert(gate.argv.length > 0, `the default gate hands runHostBaseline the command it runs — ${gate.argv.join(" ")} — and misconfiguredBaselineVerdict reads an argv with no command in it as a misconfigured gate that refuses the night`);
  assert(Number.isInteger(gate.timeoutSecs) && gate.timeoutSecs > 0, `the default gate bounds the whole-tree run at ${gate.timeoutSecs}s, which runBounded kills on and which misconfiguredBaselineVerdict also reads as a misconfiguration when it is not a whole number of seconds`);
  return gate;
}

export function baselineLineState() {
  const st = { census: {}, headers: new Set(), reds: [], failures: [], stepLines: {}, current: null, contractFailed: false, stepSecs: {} };
  assert(Object.keys(st.census).length === 0 && st.reds.length === 0, `one state is built per captured output and parseBaselineOutput accumulates into it, so a census or a red that carried in would file the previous run's verdict against this tree`);
  assert(st.current === null && st.contractFailed === false, `the state starts with no step in progress and no failed contract group: applyBaselineVerdict files a verdict only while a header named the step, and a stale current would file the first verdict under the wrong step`);
  return st;
}

export function applyBaselineHeader(st, header) {
  assert(typeof st.census === "object" && st.census !== null, `applyBaselineHeader files the step it opens under its own name in st.census, which arrived as ${typeof st.census}`);
  assert(typeof header[1] === "string" && header[1].length > 0, `applyBaselineHeader opens the section for the step the gate printed as "${JSON.stringify(header[1])}", and an empty step name would file every verdict after it under no step at all`);
  st.current = header[1];
  st.headers.add(st.current);
  if (!st.census[st.current]) st.census[st.current] = { outcome: "not-run", install: null };
}

export function applyBaselineVerdict(st, match) {
  assert(["PASS", "FAIL", "SKIP"].includes(match[1]), `applyBaselineVerdict read the gate's verdict line as ${JSON.stringify(match[1])}, and those three are the only outcomes a step comes back as`);
  assert(Array.isArray(st.failures) || st.failures === undefined, `applyBaselineVerdict pushes every non-capability FAIL onto st.failures, which main-red-evidence renders as the tests the repair issue tells the session to fix`);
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
  assert(typeof raw === "string", `applyBaselineLine classifies one line of the captured gate output (${JSON.stringify(String(raw).slice(0, 60))}), and a line that is not text matches none of the step's patterns`);
  assert(typeof st === "object" && st !== null, `applyBaselineLine files what it matched into the state parseBaselineOutput is accumulating, which arrived as ${typeof st}`);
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
  assert(typeof st.census === "object" && st.census !== null, `baselineFindings walks every step outcome the census holds to keep the rows a failed step printed, and the census arrived as ${typeof st.census}`);
  const findings = {};
  for (const [step, v] of Object.entries(st.census)) {
    if (v.outcome === "fail" && step !== "suite" && st.stepLines[step]?.length) findings[step] = boundedFindings(st.stepLines[step]);
  }
  assert(Object.values(findings).every((rows) => Array.isArray(rows)), `baselineFindings hands back the rows each failed step printed under ${JSON.stringify(Object.keys(findings))}, and main-red-evidence renders every step's rows as a list in the repair issue`);
  return findings;
}

export function parseBaselineOutput(output) {
  const st = baselineLineState();
  for (const raw of String(output ?? "").split("\n")) applyBaselineLine(st, raw);
  const { census, headers, reds, failures, contractFailed, stepSecs } = st;
  const parsed = { census, failing: reds.find((name) => !headers.has(name)) ?? null, contractFailed, failures, stepSecs, findings: baselineFindings(st) };
  assert(typeof parsed.census === "object" && typeof parsed.stepSecs === "object", `parseBaselineOutput hands back the step outcomes and their timings over ${JSON.stringify(Object.keys(parsed.census))}, and parsedRecordFields keeps both in the baseline record`);
  assert(parsed.failing === null || typeof parsed.failing === "string", `parseBaselineOutput named ${JSON.stringify(parsed.failing)} as the step that failed with no header of its own, and suiteClassification files that name as the red suite's domain`);
  return parsed;
}

export { failedLabel, failingStepNames };

export function capabilityActor(step) {
  assert(step === null || step === undefined || typeof step === "string", `capabilityActor reads the census step name ${JSON.stringify(step)} to say which side could not run it`);
  const actor = step === CONTAINER_CANARY_STEP ? "container" : "host";
  assert(actor === "container" || actor === "host", `capabilityActor called the step ${JSON.stringify(step)} ${actor}'s, and capabilityRefusalDetail prefixes only a container's step to name the side that could not run it`);
  return actor;
}

export function greenClassification(parsed) {
  const green = { verdict: "green", kind: null, step: null, domain: null, install: null, actor: "host", note: null, parsed };
  assert(green.kind === null && green.step === null, `a green baseline names neither a refusal kind nor a failing step: baselineRefusalDetail picks the night's refusal words off the kind, and a green verdict carrying one would stop the night with nothing to show`);
  assert(green.actor === "host" && green.note === null, `the green verdict is the host run's own answer with nothing left to explain, and a note on it is the wording noVerdictRefusalDetail prints for a baseline that produced none`);
  return green;
}

export function capabilityClassification(parsed, gap) {
  assert(typeof parsed.census === "object" && parsed.census !== null, `capabilityClassification looks through the census for the first step the run could not run, and the census arrived as ${typeof parsed.census}`);
  assert(typeof gap === "string" || gap === null, `the capability names the tool the host lacks — ${JSON.stringify(gap)} — and capabilityRefusalDetail prints it, or "unparsed", as the whole of the repair`);
  const step = Object.keys(parsed.census).find((k) => parsed.census[k].outcome === "capability") ?? null;
  return { verdict: "red-capability", kind: "capability", step, domain: null, install: gap, actor: capabilityActor(step), note: null, parsed };
}

export function unknownClassification({ status, timedOut, error, parsed }) {
  assert(status === undefined || Number.isFinite(status), `a baseline that produced no verdict is explained by the exit status it came back with (${JSON.stringify(status)}), which is not a status`);
  assert(timedOut === undefined || typeof timedOut === "boolean", `unknownClassification says whether the bound killed the run from ${JSON.stringify(timedOut)}, and anything else is not an answer to that`);
  return { verdict: "unknown", kind: "unknown", step: null, domain: null, install: null, actor: "host", note: timedOut ? "killed at the bound" : error ?? `exit ${status}`, parsed };
}

export function suiteClassification(parsed) {
  assert(typeof parsed === "object" && parsed !== null, `suiteClassification reads the steps that failed out of the census parseBaselineOutput built, which arrived as ${typeof parsed}`);
  const steps = failingStepNames(parsed);
  const red = { verdict: "red-suite", kind: "suite", step: steps[0] ?? null, steps, domain: parsed.failing ?? (parsed.contractFailed ? "contract group" : null), install: null, actor: "host", note: null, parsed };
  assert(red.step === null || steps.includes(red.step), `suiteClassification names ${JSON.stringify(red.step)} as the red step of a run whose census failed ${JSON.stringify(steps)}; failedLabel lists that whole set, so a step outside it would send the repair after a step that passed`);
  return red;
}

export function classifyBaselineAttempt({ status, timedOut, error, output }) {
  assert(status === undefined || Number.isFinite(status), `classifyBaselineAttempt picks the baseline's verdict off the exit status ${JSON.stringify(status)} the run came back with, and anything else is not a status`);
  assert(typeof output === "string" || output === undefined, `classifyBaselineAttempt parses the captured output of the run — ${JSON.stringify(String(output).slice(0, 60))} — to tell a step's failure from a suite's, and it is not text`);
  const parsed = parseBaselineOutput(output);
  const gap = hostToolGap(output);
  if (status === 0) return greenClassification(parsed);
  if (gap) return capabilityClassification(parsed, gap);
  if (timedOut || error || status === -1) return unknownClassification({ status, timedOut, error, parsed });
  return suiteClassification(parsed);
}
