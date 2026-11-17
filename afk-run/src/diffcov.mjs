#!/usr/bin/env node
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addedLinesByFile, fail, twinMapFromTreeish } from "./diffcovdiff.mjs";
import { candidateAndUncovered, foreignBasisInTree, judgeDiffPaths, readLcovBasis } from "./diffcovjudge.mjs";
import { emptyDiffVerdict, passVerdict, scopeCheckVerdict } from "./diffcovpass.mjs";
import { foreignBasisVerdict, noCaptureVerdict, uncoveredVerdict, unmeasuredVerdict, untraceableVerdict } from "./diffcovrefuse.mjs";

export { isCandidateLine, classifyPath } from "./diffcovscope.mjs";
export { addedLinesByFile, twinMapFromTreeish, parseLcovDA } from "./diffcovdiff.mjs";

function usage() {
  return `usage: node diffcov.mjs --root <repo> --base <ref> [--head <treeish|worktree>] --lcov <js-lcov.info> [--json <out>]\n       node diffcov.mjs --scope-check --root <repo> --base <ref> [--head <treeish|worktree>] [--json <out>]`;
}

export function scoreDiffCoverage({ root, base, head = null, lcovPath }) {
  const basis = readLcovBasis(lcovPath);
  const diffLines = addedLinesByFile({ root, base, head });
  const skipped = { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0 };
  const { judged, shellFiles, exemptShell } = judgeDiffPaths(diffLines, twinMapFromTreeish(root, head), skipped);
  if (judged.size === 0 && shellFiles.length === 0) return emptyDiffVerdict(skipped, basis.readable, lcovPath, exemptShell);
  if (shellFiles.length > 0) return untraceableVerdict(shellFiles);
  if (!basis.readable) return noCaptureVerdict(lcovPath);
  const foreign = foreignBasisInTree({ root, head, da: basis.da, judged });
  if (foreign.foreignPaths.length > 0 || foreign.foreignContent.length > 0) {
    return foreignBasisVerdict({ foreignPaths: foreign.foreignPaths, foreignContent: foreign.foreignContent, treeish: head ?? "the working tree" });
  }
  const { uncovered, unmeasuredFiles, judgedCandidates } = candidateAndUncovered({ root, head, judged, da: basis.da, skipped });
  if (unmeasuredFiles.length > 0) return unmeasuredVerdict(unmeasuredFiles);
  if (uncovered.length > 0) return uncoveredVerdict(uncovered);
  return passVerdict({ judgedSize: judged.size, judgedCandidates, skipped, lcovPath, exemptShell });
}

export function scopeCheck({ root, base, head = null }) {
  const diffLines = addedLinesByFile({ root, base, head });
  const skipped = { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0 };
  const { judged, shellFiles, exemptShell } = judgeDiffPaths(diffLines, twinMapFromTreeish(root, head), skipped);
  return scopeCheckVerdict({ shellFiles, exemptShell, judged: { files: judged.size, lines: 0 } });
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

function cliVerdict({ root, base, head, lcovArg, scopeOnly }) {
  if (scopeOnly) return scopeCheck({ root, base, head });
  return scoreDiffCoverage({ root, base, head, lcovPath: isAbsolute(lcovArg) ? lcovArg : resolve(root, lcovArg) });
}

export function runCli(argv) {
  const { root: rootArg, base, head, lcov: lcovArg, json: jsonPath, scopeCheck: scopeOnly } = cliFlags(argv);
  if (!rootArg || !base || (!scopeOnly && !lcovArg)) {
    console.error(usage());
    process.exit(2);
  }
  const root = resolve(rootArg);
  const verdict = cliVerdict({ root, base, head, lcovArg, scopeOnly });
  if (jsonPath) writeVerdictFile(jsonPath, verdict);
  console.log(JSON.stringify(verdict, null, 2));
  if (verdict.verdict === "pass") {
    console.error(`diffcov: pass — ${verdict.detail}`);
    process.exit(0);
  }
  console.error(`diffcov: refuse (${verdict.kind}) — ${verdict.detail}`);
  console.error(`diffcov: repair — ${verdict.repair}`);
  console.error(
    `diffcov: re-run — node ${fileURLToPath(import.meta.url)} ${scopeOnly ? "--scope-check " : ""}--root <repo> --base <base> [--head <tree>]${scopeOnly ? "" : " --lcov <js-lcov.info>"} [--json <out>]`,
  );
  process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
