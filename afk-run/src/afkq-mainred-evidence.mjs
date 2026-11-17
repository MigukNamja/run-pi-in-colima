import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBaselineOutput } from "./afkq-baselineparse.mjs";
import { BASELINE_RECORD } from "./afkq-constants.mjs";

export const MAIN_RED_TAG = "afk:main-red";

export function failingStepNames(parsed) {
  return Object.entries(parsed?.census ?? {})
    .filter(([, v]) => v.outcome === "fail" || v.outcome === "capability")
    .map(([step]) => step);
}

export function failingTestLines(tests) {
  return ["- failing tests:", ...tests.map((f) => `    - ${f.name}${f.reason ? ` — ${f.reason}` : ""}`)];
}

export function baselineLogParse(root, log) {
  if (!log) return null;
  try {
    return parseBaselineOutput(readFileSync(join(root, log), "utf8"));
  } catch {
    return null;
  }
}

export function mainRedEvidence(root, record) {
  const domain = record.failing?.domain ?? null;
  const lines = [`- failing domain: ${domain ?? (record.failing?.step ?? "the suite step")}`];
  const parsed = baselineLogParse(root, Array.isArray(record.logs) ? record.logs.at(-1) ?? null : null);
  const failingSteps = failingStepNames(parsed);
  if (failingSteps.length) lines.push(`- failing steps: ${failingSteps.join(", ")}`);
  const tests = parsed?.failures ?? [];
  if (tests.length) lines.push(...failingTestLines(tests));
  if (parsed?.contractFailed) lines.push("- the cross-domain contract group failed");
  lines.push("- install lines are filtered out as capability: a step that cannot run here is a host tool gap, never a suite failure to chase");
  return lines;
}

export function mainRedTitle(record) {
  const domain = record.failing?.domain;
  return domain ? `AFK main is red — ${domain}` : "AFK main is red";
}

export function mainRedIssueBody({ sha, record, evidence }) {
  return [
    `<!-- ${MAIN_RED_TAG} -->`,
    "The launch's host baseline is red: `main` failed the whole-tree gate (`CI=true npm run verify -- --all --strict`) before any ticket session, and the night refuses to write on a red tree. This issue is that repair's own ticket (#606): the launcher's one repair run works from the evidence below, commits `main-red: <what changed>` — never a `#<n>:` subject (closure derives from `#<n>:` prefixes, so a borrowed number would silently close a ticket the workaround only patched) — and lands only through the boundary's whole-tree gate, judged by the same run as anything else. No re-baseline runs tonight: the boundary's green run is the evidence, and the next night's baseline re-judges the tree. A repair that does not go green lands nothing — no publish — and this issue stays open carrying the refusal.",
    "",
    `- baseline: ${record.verdict} at ${String(sha).slice(0, 12)} (${record.durationSecs}s)`,
    ...evidence,
    `- captured output: ${Array.isArray(record.logs) ? record.logs.at(-1) ?? "(none)" : "(none)"} (machine-local)`,
    `- record: .sandcastle/${BASELINE_RECORD} (machine-local)`,
  ].join("\n");
}

export function mainRedRefusalComment({ sync, baseline }) {
  const refused = sync.outcome === "refused";
  const head = refused
    ? `The main-red repair did not go green: the boundary refused (${sync.kind ?? "unknown"}) — nothing was published and main is untouched.`
    : "The main-red repair produced nothing: the session committed no repair, nothing was published, and main is untouched — the tree is still red.";
  return [
    head,
    "",
    `- baseline: ${baseline.refusal.detail}`,
    refused ? `- boundary refusal: ${sync.detail ?? sync.kind}` : null,
    "",
    "The repair lands only through the boundary's whole-tree gate; a repair that does not go green lands nothing. This issue stays open carrying the refusal (#606) — the next red-suite launch files its own repair issue and buys its own repair run.",
  ].filter((line) => line !== null).join("\n");
}
