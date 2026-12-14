import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBaselineOutput } from "./afkq-baselineparse.mjs";
import { failedLabel, failingStepNames, firstFindingRow, RANGE_STEPS, reproductionCommand } from "./afkq-baselinerange.mjs";
import { BASELINE_RECORD } from "./afkq-constants.mjs";

export const MAIN_RED_TAG = "afk:main-red";

export { failingStepNames };

export function findingLines(findings) {
  assert(findings === undefined || findings === null || typeof findings === "object", `the repair issue carries what the failing steps actually said (${JSON.stringify(findings)}), and findings that are not a map would put the log's own words in the issue nowhere`);
  const rows = Object.entries(findings ?? {});
  assert(rows.every(([, list]) => Array.isArray(list)), `every step's findings are the rows the run printed for it, and a step whose rows are not a list would fail the issue's own rendering on the line that quotes them`);
  return rows.flatMap(([step, list]) => [`- findings (${step}):`, ...list.map((r) => `    ${r}`)]);
}

export function recordFailing(root, record) {
  assert(typeof record === "object", `the repair issue's evidence is read back out of the baseline record the run wrote (${JSON.stringify(record)}), and anything else would file the night's red under no record at all`);
  assert(Array.isArray(record.logs) || record.logs === undefined, `the log the evidence is read from is the last one the baseline run kept (${JSON.stringify(record.logs)}), and a log field that is not a list would read the evidence out of nothing`);
  const log = baselineLogParse(root, Array.isArray(record.logs) ? record.logs.at(-1) ?? null : null);
  const failing = record.failing;
  const steps = failing?.steps?.length ? failing.steps : failingStepNames(log);
  const findings = record.failing?.findings && Object.keys(record.failing.findings).length ? record.failing.findings : log?.findings ?? {};
  return { parsed: log, steps, findings, domain: record.failing?.domain ?? null };
}

export function failingTestLines(tests) {
  assert(Array.isArray(tests), `the repair issue names the tests the failing steps printed (${JSON.stringify(tests)}), and a failing set that is not a list would tell the repair which tests to fix by naming none`);
  const named = tests.map((f) => f.name);
  assert(named.every((n) => typeof n === "string" && n.length > 0), `every failing test is named by the test the runner printed it under, and ${JSON.stringify(named)} would send the repair after a test that no runner printed`);
  return ["- failing tests:", ...tests.map((f) => `    - ${f.name}${f.reason ? ` — ${f.reason}` : ""}`)];
}

export function baselineLogParse(root, log) {
  assert(typeof root === "string" && root.length > 0, `the baseline's captured output is read out of ${JSON.stringify(root)}, the tree the run judged, and an empty one would read the evidence from the launcher's own tree`);
  assert(log === null || log === undefined || typeof log === "string", `the captured output the evidence is parsed from is the log the run kept (${JSON.stringify(log)}), and one that is not a path would parse the baseline's answer from nothing`);
  if (!log) return null;
  try {
    return parseBaselineOutput(readFileSync(join(root, log), "utf8"));
  } catch {
    return null;
  }
}

export function mainRedEvidence(root, record) {
  assert(typeof record === "object" && record !== null, `the whole repair issue is built from the baseline record (${JSON.stringify(record)}), and anything else would file a red tree with no verdict, no steps and no log to reproduce it from`);
  assert(Array.isArray(record.logs) || record.logs === undefined, `the repair is told where the captured output lives (${JSON.stringify(record.logs)}), and a log field that is not a list would tell it the run kept nothing when it did`);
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
  assert(record === null || record === undefined || typeof record === "object", `the repair issue's title names what is red (${JSON.stringify(record && record.failing)}), and anything else would open a repair issue titled "AFK main is red" with no domain, step or location in it`);
  const domain = record.failing?.domain;
  if (domain) return `AFK main is red — ${domain}`;
  const step = record.failing?.step;
  if (!step) return "AFK main is red";
  const row = firstFindingRow({ [step]: record.failing?.findings?.[step] ?? [] });
  assert(row === null || row.location.length > 0, `the title points the repair at the finding the baseline printed (${JSON.stringify(row)}), and one with no location would send it after a red step with nowhere to look`);
  return `AFK main is red — ${step}${row ? `: ${row.location}` : ""}`;
}

export function mainRedIssueBody({ sha, record, evidence }) {
  assert(Array.isArray(evidence) && evidence.length > 0, `the repair issue's body is its evidence (${JSON.stringify(evidence)}), and one that is empty would open the night's only repair ticket telling the session nothing is failing`);
  assert(typeof sha === "string" && sha.length > 0, `the repair issue is filed against the tree the baseline judged (${JSON.stringify(sha)}), and anything else would send the repair session to a tree the launcher never ran`);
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
  assert(typeof sync === "object", `the mismatch line exists because the repair's own note said it could not reproduce, and the queue handed it ${JSON.stringify(sync)}, so a repair's silence would be called a classifier mismatch`);
  assert(sync.agentNote === undefined || typeof sync.agentNote === "string", `the line is called only when the repair's own note said it could not reproduce (${JSON.stringify(sync.agentNote)}), and a note that is not text would be tested as though the repair had said it`);
  if (!COULD_NOT_REPRODUCE.test(sync.agentNote ?? "")) return null;
  const baselineRecord = baseline.record;
  const steps = (baselineRecord?.failing?.steps ?? []).filter((s) => RANGE_STEPS.includes(s));
  if (steps.length === 0) return null;
  return `- classifier/base mismatch, not a transient or host-specific failure: the repair reported it could not reproduce, but the baseline named the range-relative step ${steps.join(", ")} over ${baseline.record.baseSha ?? "an unrecorded base"} → ${baseline.record.headSha ?? "an unrecorded head"}; a bare run over the repair worktree's own range judges nothing — rerun it as \`${reproductionCommand(baseline.record.failing, baseline.record) ?? "the pinned VERIFY_BASE/VERIFY_HEAD command"}\``;
}

export function mainRedRefusalComment({ sync, baseline }) {
  assert(typeof sync === "object" && sync !== null, `the issue is closed out with what the boundary did with the repair (${JSON.stringify(sync)}), and anything else would tell the ticket the repair landed when nothing was published`);
  assert(typeof baseline === "object" && baseline !== null, `the ticket carries the baseline's own refusal detail (${JSON.stringify(baseline)}), and anything else would close a red tree out with no reason recorded on the issue`);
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
