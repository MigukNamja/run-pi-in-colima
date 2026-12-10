import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "../afkgit.mjs";
import { BASELINE_RECORD } from "./afkq-constants.mjs";

export const RANGE_STEPS = ["comments", "secrets", "assertions", "health", "reachability"];

export const FINDINGS_CAP = 12;

export const FINDING_LINE_CAP = 300;

export function readPriorBaseline(root) {
  let rec = null;
  try {
    assert(typeof root === "string", `readPriorBaseline got root ${typeof root}; pass the repository path`);
    rec = JSON.parse(readFileSync(join(root, ".sandcastle", BASELINE_RECORD), "utf8"));
  } catch {
    rec = null;
  }
  const prior = rec && typeof rec === "object" ? rec : null;
  assert(prior === null || typeof prior === "object", `readPriorBaseline parsed ${JSON.stringify(rec)}; it returns the record object or null`);
  return prior;
}

export function isAncestor(root, sha, head) {
  assert(typeof root === "string" && typeof sha === "string" && typeof head === "string", `isAncestor got root=${typeof root} sha=${typeof sha} head=${typeof head}; pass repository paths and commit shas`);
  const ancestor = gitOut(["merge-base", "--is-ancestor", sha, head], root) !== null && gitOut(["cat-file", "-e", `${sha}^{commit}`], root) !== null;
  assert(typeof ancestor === "boolean", `isAncestor answered ${JSON.stringify(ancestor)}; it returns whether ${sha} is an ancestor of ${head}`);
  return ancestor;
}

export function priorGreenSha(root, head) {
  const prior = readPriorBaseline(root);
  const sha = prior?.verdict === "green" ? prior.sha : prior?.lastGreenSha;
  const green = typeof sha === "string" && sha && isAncestor(root, sha, head) ? sha : null;
  assert(green === null || (typeof green === "string" && green.length > 0), `priorGreenSha resolved ${JSON.stringify(green)}; it returns a non-empty green sha or null`);
  assert(prior === null || typeof prior === "object", `priorGreenSha read ${JSON.stringify(prior)} as the prior baseline; it is the record object or nothing`);
  return green;
}

export function rootCommitOf(root) {
  assert(typeof root === "string", `rootCommitOf got root ${typeof root}; pass the repository path`);
  const rootSha = (gitOut(["rev-list", "--max-parents=0", "HEAD"], root) ?? "").split("\n").filter(Boolean).at(-1) ?? null;
  assert(rootSha === null || (typeof rootSha === "string" && rootSha.length > 0), `rootCommitOf resolved ${JSON.stringify(rootSha)}; it returns the root commit sha or null`);
  return rootSha;
}

export function resolveBaselineRange(root) {
  assert(typeof root === "string", `resolveBaselineRange got root ${typeof root}; pass the repository path`);
  const headSha = gitOut(["rev-parse", "HEAD"], root) ?? "unknown";
  const lastGreenSha = priorGreenSha(root, headSha);
  const range = { baseSha: lastGreenSha ?? rootCommitOf(root) ?? headSha, headSha, lastGreenSha };
  assert(typeof range.baseSha === "string" && range.baseSha.length > 0, `resolveBaselineRange resolved baseSha ${JSON.stringify(range.baseSha)}; it must pin a starting sha`);
  return range;
}

export function rangeEnv(range) {
  assert(range === undefined || range === null || typeof range === "object", `rangeEnv got range ${typeof range}; pass the value resolveBaselineRange returned`);
  const env = range ? { VERIFY_BASE: range.baseSha, VERIFY_HEAD: range.headSha } : {};
  assert(env !== null && typeof env === "object", `rangeEnv built ${JSON.stringify(env)}; it returns the gate env carrying the pinned range, or an empty env for no range`);
  return env;
}

export function boundedFindings(lines) {
  assert(Array.isArray(lines), `boundedFindings got lines ${typeof lines}; pass the captured gate output lines`);
  const rows = lines.filter((l) => /│|\berror\b|\bwarning\b|\bFAIL\b/i.test(l));
  const bounded = (rows.length ? rows : lines).slice(0, FINDINGS_CAP).map((l) => l.slice(0, FINDING_LINE_CAP));
  assert(bounded.length <= FINDINGS_CAP, `boundedFindings kept ${bounded.length} rows; the cap is ${FINDINGS_CAP}`);
  return bounded;
}

export function failingStepNames(parsed) {
  assert(parsed === undefined || parsed === null || typeof parsed === "object", `failingStepNames got parsed ${typeof parsed}; pass the value parseBaselineOutput returned`);
  const names = Object.entries(parsed?.census ?? {})
    .filter(([, v]) => v.outcome === "fail" || v.outcome === "capability")
    .map(([step]) => step);
  assert(Array.isArray(names) && names.every((s) => typeof s === "string"), `failingStepNames collected ${JSON.stringify(names)}; every entry is a census step name`);
  return names;
}

export function failedLabel({ domain, steps, suitePassed }) {
  const stepList = steps ?? [];
  assert(Array.isArray(stepList), `failedLabel got steps ${typeof steps}; pass the record's failing.steps array`);
  const names = domain ? [`suite:${domain}`] : [];
  for (const s of stepList) if (!(domain && s === "suite")) names.push(s);
  if (names.length === 0) return "unparsed";
  const suffix = suitePassed && !names.includes("suite") ? " (suite passed)" : "";
  const label = `${names.join(", ")}${suffix}`;
  assert(label.length > 0, `failedLabel built ${JSON.stringify(label)}; it names the failed steps of the record`);
  return label;
}

export function reproductionCommand(failing, record) {
  assert(record === undefined || record === null || typeof record === "object", `reproductionCommand got record ${typeof record}; pass the baseline record`);
  if (!record?.baseSha || !record?.headSha) return null;
  const steps = (failing?.steps ?? []).filter((s) => s !== "suite");
  const wholeSuite = failing?.domain || (failing?.steps ?? []).includes("suite");
  const only = steps.map((s) => `--only ${s}`).join(" ");
  const tail = wholeSuite ? "--all --strict" : `--strict ${only}`.trim();
  const command = `VERIFY_BASE=${record.baseSha} VERIFY_HEAD=${record.headSha} CI=true npm run verify -- ${tail}`;
  assert(command.startsWith(`VERIFY_BASE=${record.baseSha}`), `reproductionCommand built ${command}; it must start from the pinned base sha`);
  return command;
}

export function firstFindingRow(findings) {
  assert(findings === undefined || findings === null || typeof findings === "object", `firstFindingRow got findings ${typeof findings}; pass the record's findings keyed by step`);
  const cells = [];
  const tail = [];
  for (const rows of Object.values(findings ?? {})) {
    for (const row of rows) {
      cells.length = 0;
      for (const cell of row.split("│")) cells.push(cell.trim());
      if (cells.length < 3 || !cells[1]) continue;
      for (let i = 2; i < cells.length; i += 1) tail.push(cells[i]);
      const found = { step: null, location: cells[1], message: tail.join(" ") };
      assert(found.location.length > 0, `firstFindingRow resolved ${JSON.stringify(found)}; it carries the first finding's location and message`);
      return found;
    }
  }
  return null;
}
