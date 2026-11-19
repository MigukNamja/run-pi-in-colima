import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "../afkgit.mjs";
import { BASELINE_RECORD } from "./afkq-constants.mjs";

export const RANGE_STEPS = ["comments", "secrets", "assertions", "health", "reachability"];

export const FINDINGS_CAP = 12;

export const FINDING_LINE_CAP = 300;

export function readPriorBaseline(root) {
  try {
    const rec = JSON.parse(readFileSync(join(root, ".sandcastle", BASELINE_RECORD), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

export function isAncestor(root, sha, head) {
  return gitOut(["merge-base", "--is-ancestor", sha, head], root) !== null && gitOut(["cat-file", "-e", `${sha}^{commit}`], root) !== null;
}

export function priorGreenSha(root, head) {
  const prior = readPriorBaseline(root);
  const sha = prior?.verdict === "green" ? prior.sha : prior?.lastGreenSha;
  return typeof sha === "string" && sha && isAncestor(root, sha, head) ? sha : null;
}

export function rootCommitOf(root) {
  return (gitOut(["rev-list", "--max-parents=0", "HEAD"], root) ?? "").split("\n").filter(Boolean).at(-1) ?? null;
}

export function resolveBaselineRange(root) {
  const headSha = gitOut(["rev-parse", "HEAD"], root) ?? "unknown";
  const lastGreenSha = priorGreenSha(root, headSha);
  return { baseSha: lastGreenSha ?? rootCommitOf(root) ?? headSha, headSha, lastGreenSha };
}

export function rangeEnv(range) {
  return range ? { VERIFY_BASE: range.baseSha, VERIFY_HEAD: range.headSha } : {};
}

export function boundedFindings(lines) {
  const rows = lines.filter((l) => /│|\berror\b|\bwarning\b|\bFAIL\b/i.test(l));
  return (rows.length ? rows : lines).slice(0, FINDINGS_CAP).map((l) => l.slice(0, FINDING_LINE_CAP));
}

export function failingStepNames(parsed) {
  return Object.entries(parsed?.census ?? {})
    .filter(([, v]) => v.outcome === "fail" || v.outcome === "capability")
    .map(([step]) => step);
}

export function failedLabel({ domain, steps, suitePassed }) {
  const names = domain ? [`suite:${domain}`] : [];
  for (const s of steps ?? []) if (!(domain && s === "suite")) names.push(s);
  if (names.length === 0) return "unparsed";
  return `${names.join(", ")}${suitePassed && !names.includes("suite") ? " (suite passed)" : ""}`;
}

export function reproductionCommand(failing, record) {
  if (!record?.baseSha || !record?.headSha) return null;
  const steps = (failing?.steps ?? []).filter((s) => s !== "suite");
  const wholeSuite = failing?.domain || (failing?.steps ?? []).includes("suite");
  const only = steps.map((s) => `--only ${s}`).join(" ");
  const tail = wholeSuite ? "--all --strict" : `--strict ${only}`.trim();
  return `VERIFY_BASE=${record.baseSha} VERIFY_HEAD=${record.headSha} CI=true npm run verify -- ${tail}`;
}

export function firstFindingRow(findings) {
  for (const rows of Object.values(findings ?? {})) {
    for (const row of rows) {
      const cells = row.split("│").map((c) => c.trim());
      if (cells.length >= 3 && cells[1]) return { step: null, location: cells[1], message: cells.slice(2).join(" ") };
    }
  }
  return null;
}
