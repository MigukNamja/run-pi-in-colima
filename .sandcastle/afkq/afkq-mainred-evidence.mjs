import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBaselineOutput } from "./afkq-baselineparse.mjs";
import { failedLabel, failingStepNames, firstFindingRow, RANGE_STEPS, reproductionCommand } from "./afkq-baselinerange.mjs";
import { BASELINE_RECORD } from "./afkq-constants.mjs";

export const MAIN_RED_TAG = "afk:main-red";

export { failingStepNames };

export function findingLines(findings) {
  return Object.entries(findings ?? {}).flatMap(([step, rows]) => [`- findings (${step}):`, ...rows.map((r) => `    ${r}`)]);
}

export function recordFailing(root, record) {
  const log = baselineLogParse(root, Array.isArray(record.logs) ? record.logs.at(-1) ?? null : null);
  const steps = record.failing?.steps?.length ? record.failing.steps : failingStepNames(log);
  const findings = record.failing?.findings && Object.keys(record.failing.findings).length ? record.failing.findings : log?.findings ?? {};
  return { parsed: log, steps, findings, domain: record.failing?.domain ?? null };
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
  const { parsed, steps, findings, domain } = recordFailing(root, record);
  const suitePassed = (record.census ?? parsed?.census)?.suite?.outcome === "pass";
  const lines = [];
  if (domain) lines.push(`- failing domain: ${domain}`);
  lines.push(`- failing steps: ${failedLabel({ domain: null, steps, suitePassed })}`);
  lines.push(...findingLines(findings));
  const tests = parsed?.failures ?? [];
  if (tests.length) lines.push(...failingTestLines(tests));
  if (parsed?.contractFailed) lines.push("- the cross-domain contract group failed");
  const command = reproductionCommand({ steps, domain }, record);
  if (command) lines.push(`- reproduce with the pinned range (a bare \`npm run verify\` judges a different range and can pass): \`${command}\``);
  if (steps.some((s) => RANGE_STEPS.includes(s))) lines.push(`- range: ${record.baseSha} → ${record.headSha}; these steps judge a commit range, so they are reproducible only with that base and head`);
  lines.push("- install lines are filtered out as capability: a step that cannot run here is a host tool gap, never a suite failure to chase");
  return lines;
}

export function mainRedTitle(record) {
  const domain = record.failing?.domain;
  if (domain) return `AFK main is red — ${domain}`;
  const step = record.failing?.step;
  if (!step) return "AFK main is red";
  const row = firstFindingRow({ [step]: record.failing?.findings?.[step] ?? [] });
  return `AFK main is red — ${step}${row ? `: ${row.location}` : ""}`;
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

export const COULD_NOT_REPRODUCE = /(could not|couldn't|cannot|can't|unable to|not) reproduc/i;

export function rangeMismatchLine({ sync, baseline }) {
  if (!COULD_NOT_REPRODUCE.test(sync.agentNote ?? "")) return null;
  const steps = (baseline.record?.failing?.steps ?? []).filter((s) => RANGE_STEPS.includes(s));
  if (steps.length === 0) return null;
  return `- classifier/base mismatch, not a transient or host-specific failure: the repair reported it could not reproduce, but the baseline named the range-relative step ${steps.join(", ")} over ${baseline.record.baseSha ?? "an unrecorded base"} → ${baseline.record.headSha ?? "an unrecorded head"}; a bare run over the repair worktree's own range judges nothing — rerun it as \`${reproductionCommand(baseline.record.failing, baseline.record) ?? "the pinned VERIFY_BASE/VERIFY_HEAD command"}\``;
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
    rangeMismatchLine({ sync, baseline }),
    "",
    "The repair lands only through the boundary's whole-tree gate; a repair that does not go green lands nothing. This issue stays open carrying the refusal (#606) — the next red-suite launch files its own repair issue and buys its own repair run.",
  ].filter((line) => line !== null).join("\n");
}
