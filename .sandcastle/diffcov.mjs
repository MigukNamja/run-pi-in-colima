#!/usr/bin/env node
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail } from "./diffcovdiff.mjs";
import { candidateAndUncovered, foreignBasisInTree, judgeDiff, readLcovBasis } from "./diffcovjudge.mjs";
import { emptyDiffVerdict, passVerdict, scopeCheckVerdict } from "./diffcovpass.mjs";
import { invalidTrailerVerdict, invalidTrailers, movedFromTrailers } from "./diffcovtrailers.mjs";
import { hintText, movedExemption, movedHint } from "./diffcovmovedscope.mjs";
import { humanOnlySetting } from "./afkq/afkq-settings.mjs";
import { foreignBasisVerdict, noCaptureVerdict, uncoveredVerdict, unmeasuredVerdict, untraceableVerdict } from "./diffcovrefuse.mjs";

export { isCandidateLine, classifyPath } from "./diffcovscope.mjs";
export { addedLinesByFile, twinMapFromTreeish, parseLcovDA } from "./diffcovdiff.mjs";

function usage() {
  return `usage: node diffcov.mjs --root <repo> --base <ref> [--head <treeish|worktree>] --lcov <js-lcov.info> [--strand <rev>] [--json <out>]\n       node diffcov.mjs --scope-check --root <repo> --base <ref> [--head <treeish|worktree>] [--json <out>]`;
}

function earlyRefusal({ shellFiles, basis, lcovPath }) {
  if (shellFiles.length > 0) return untraceableVerdict(shellFiles);
  if (!basis.readable) return noCaptureVerdict(lcovPath);
  return null;
}

function foreignRefusal({ root, head, basis, judged }) {
  const foreign = foreignBasisInTree({ root, head, da: basis.da, judged });
  if (foreign.foreignPaths.length === 0 && foreign.foreignContent.length === 0) return null;
  return foreignBasisVerdict({ ...foreign, treeish: head ?? "the working tree" });
}

function withMovedHint(verdict, { root, base, head, judged, uncovered, trailers }) {
  if (trailers.length > 0) return verdict;
  const hint = movedHint({ root, base, head, judged, uncovered });
  if (!hint) return verdict;
  return { ...verdict, movedHint: hint, repair: verdict.repair + hintText(hint) };
}

function scoredVerdict({ scored, judged, skipped, lcovPath, exemptShell, hintArgs }) {
  if (scored.unmeasuredFiles.length > 0) return unmeasuredVerdict(scored.unmeasuredFiles);
  if (scored.uncovered.length > 0) return withMovedHint(uncoveredVerdict(scored.uncovered), { ...hintArgs, uncovered: scored.uncovered });
  return passVerdict({ judgedSize: judged.size, judgedCandidates: scored.judgedCandidates, skipped, lcovPath, exemptShell });
}

function withWaiver(verdict, waivedShell) {
  if (waivedShell.length === 0 || verdict.verdict !== "pass") return verdict;
  return { ...verdict, waivedShell, detail: `${verdict.detail}; waived (human-only lock off): no coverage requirement for ${waivedShell.join(", ")}` };
}

export function scoreDiffCoverage({ root, base, head = null, lcovPath, waiveShell = false, strand = null, movedFrom = [] }) {
  const judgedDiff = judgeDiff({ root, base, head });
  const waived = waiveShell ? judgedDiff.shellFiles : [];
  const verdict = scoreJudged({ root, base, head, lcovPath, strand, movedFrom, judgedDiff: { ...judgedDiff, shellFiles: waiveShell ? [] : judgedDiff.shellFiles } });
  return withWaiver(verdict, waived);
}

function scoreJudged({ root, base, head, lcovPath, judgedDiff, strand, movedFrom }) {
  const basis = readLcovBasis(lcovPath);
  const { judged, shellFiles, exemptShell, skipped } = judgedDiff;
  if (judged.size === 0 && shellFiles.length === 0) return emptyDiffVerdict(skipped, basis.readable, lcovPath, exemptShell);
  const refusal = earlyRefusal({ shellFiles, basis, lcovPath }) ?? foreignRefusal({ root, head, basis, judged });
  if (refusal) return refusal;
  const trailers = [...new Set([...movedFromTrailers({ root, base, strand }), ...movedFrom])];
  const bad = invalidTrailers({ root, base, paths: trailers });
  if (bad.length > 0) return invalidTrailerVerdict(bad);
  const exempt = movedExemption({ root, base, head, judged, paths: trailers });
  const scored = candidateAndUncovered({ root, head, judged, da: basis.da, skipped, exempt });
  return scoredVerdict({ scored, judged, skipped, lcovPath, exemptShell, hintArgs: { root, base, head, judged, trailers } });
}

export function scopeCheck({ root, base, head = null, waiveShell = false }) {
  const { judged, shellFiles, exemptShell } = judgeDiff({ root, base, head });
  const verdict = scopeCheckVerdict({ shellFiles: waiveShell ? [] : shellFiles, exemptShell, judged: { files: judged.size, lines: 0 } });
  return withWaiver(verdict, waiveShell ? shellFiles : []);
}

function cliFlags(argv) {
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    root: get("--root"),
    base: get("--base"),
    head: get("--head") ?? null,
    lcov: get("--lcov"),
    json: get("--json"),
    strand: get("--strand") ?? null,
    scopeCheck: argv.includes("--scope-check"),
  };
}

function writeVerdictFile(jsonPath, verdict) {
  try {
    mkdirSync(resolve(jsonPath, ".."), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(verdict, null, 2) + "\n");
  } catch (e) {
    fail(`cannot write --json ${jsonPath}: ${e?.message ?? e}`);
  }
}

function cliVerdict({ root, base, head, lcovArg, scopeOnly, strand }) {
  const waiveShell = !humanOnlySetting(process.env.AFK_HUMAN_ONLY).on;
  if (scopeOnly) return scopeCheck({ root, base, head, waiveShell });
  return scoreDiffCoverage({ root, base, head, waiveShell, strand, lcovPath: isAbsolute(lcovArg) ? lcovArg : resolve(root, lcovArg) });
}

function reportVerdict(verdict, scopeOnly) {
  if (verdict.verdict === "pass") {
    console.error(`diffcov: pass — ${verdict.detail}`);
    return 0;
  }
  console.error(`diffcov: refuse (${verdict.kind}) — ${verdict.detail}`);
  console.error(`diffcov: repair — ${verdict.repair}`);
  console.error(
    `diffcov: re-run — node ${fileURLToPath(import.meta.url)} ${scopeOnly ? "--scope-check " : ""}--root <repo> --base <base> [--head <tree>]${scopeOnly ? "" : " --lcov <js-lcov.info>"} [--json <out>]`,
  );
  return 1;
}

export function runCli(argv) {
  const { root: rootArg, base, head, lcov: lcovArg, json: jsonPath, scopeCheck: scopeOnly, strand } = cliFlags(argv);
  if (!rootArg || !base || (!scopeOnly && !lcovArg)) {
    console.error(usage());
    process.exit(2);
  }
  const verdict = cliVerdict({ root: resolve(rootArg), base, head, lcovArg, scopeOnly, strand });
  if (jsonPath) writeVerdictFile(jsonPath, verdict);
  console.log(JSON.stringify(verdict, null, 2));
  process.exit(reportVerdict(verdict, scopeOnly));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
