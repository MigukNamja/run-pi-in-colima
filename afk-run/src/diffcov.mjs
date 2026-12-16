#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { diffcovFail, Refusal } from "./diffcovdiff.mjs";
import { candidateAndUncovered, foreignBasisInTree, judgeDiff, readLcovBasis } from "./diffcovjudge.mjs";
import { emptyDiffVerdict, passVerdict, scopeCheckVerdict } from "./diffcovpass.mjs";
import { invalidTrailerVerdict, invalidTrailers, movedFromTrailers } from "./diffcovtrailers.mjs";
import { hintText, movedExemption, movedHint } from "./diffcovmovedscope.mjs";
import { afkKnobs } from "./afkq/afkq-settings.mjs";
import { foreignBasisVerdict, noCaptureVerdict, uncoveredVerdict, unmeasuredVerdict, untraceableVerdict } from "./diffcovrefuse.mjs";

export { isCandidateLine, classifyPath } from "./diffcovscope.mjs";
export { addedLinesByFile, twinMapFromTreeish, parseLcovDA } from "./diffcovdiff.mjs";

function usage() {
  const text = `usage: node diffcov.mjs --root <repo> --base <ref> [--head <treeish|worktree>] --lcov <js-lcov.info> [--strand <rev>] [--json <out>]\n       node diffcov.mjs --scope-check --root <repo> --base <ref> [--head <treeish|worktree>] [--json <out>]`;
  assert(text.length > 0, `usage prints ${JSON.stringify(text)} whenever the command line is missing a required flag, and a blank usage is a refusal the operator has nothing to act on`);
  const unnamed = ["--root", "--base", "--lcov", "--scope-check"].filter((f) => !text.includes(f));
  assert(unnamed.length === 0, `usage does not name ${JSON.stringify(unnamed)}, which cliFlags reads off the command line and runCli refuses without — an operator reading it is never told those flags exist`);
  return text;
}

function earlyRefusal({ shellFiles, basis, lcovPath }) {
  assert(Array.isArray(shellFiles), `earlyRefusal looked at ${typeof shellFiles} shell files in the diff, and scoreJudged takes that list out of judgeDiff's answer`);
  assert(typeof basis?.readable === "boolean", `earlyRefusal read the capture as ${JSON.stringify(basis?.readable)}, and readLcovBasis answers whether the operator's --lcov could be read at all`);
  assert(typeof lcovPath === "string" && lcovPath.length > 0, `earlyRefusal refuses on the capture at ${JSON.stringify(lcovPath)}, and a blank there names no file for the operator to look for`);
  if (shellFiles.length > 0) return untraceableVerdict(shellFiles);
  if (!basis.readable) return noCaptureVerdict(lcovPath);
  return null;
}

function foreignRefusal({ root, head, basis, judged }) {
  assert(typeof root === "string" && root.length > 0, `foreignRefusal compared the capture against the tree at ${JSON.stringify(root)}, and scoreJudged hands it the --root runCli resolved`);
  assert(head === null || typeof head === "string", `foreignRefusal compared the capture against the revision ${JSON.stringify(head)}, which is either a treeish or null for the worktree`);
  assert(judged instanceof Map, `foreignRefusal read the judged lines out of ${typeof judged}, and judgeDiff builds that map of the diff's own added lines`);
  const foreign = foreignBasisInTree({ root, head, da: basis.da, judged });
  if (foreign.foreignPaths.length === 0 && foreign.foreignContent.length === 0) return null;
  return foreignBasisVerdict({ ...foreign, treeish: head ?? "the working tree" });
}

function withMovedHint(verdict, { root, base, head, judged, uncovered, trailers }) {
  assert(Array.isArray(trailers), `withMovedHint offered a Moved-from hint over ${typeof trailers} trailers the landing already carries, and scoreJudged hands it the deduplicated set it checked`);
  assert(typeof verdict?.repair === "string", `withMovedHint appended its hint to the repair of ${JSON.stringify(verdict?.kind)}, and the hint only reads as a repair if the verdict already carries one`);
  if (trailers.length > 0) return verdict;
  const hint = movedHint({ root, base, head, judged, uncovered });
  if (!hint) return verdict;
  return { ...verdict, movedHint: hint, repair: verdict.repair + hintText(hint) };
}

function scoredVerdict({ scored, judged, skipped, lcovPath, exemptShell, hintArgs }) {
  assert(Array.isArray(scored?.unmeasuredFiles) && Array.isArray(scored?.uncovered), `scoredVerdict was handed the score as ${typeof scored?.unmeasuredFiles} and ${typeof scored?.uncovered}, and candidateAndUncovered answers both lists`);
  assert(judged instanceof Map, `scoredVerdict counted ${judged?.size ?? typeof judged} judged files, and scoreJudged hands it judgeDiff's own map`);
  if (scored.unmeasuredFiles.length > 0) return unmeasuredVerdict(scored.unmeasuredFiles);
  if (scored.uncovered.length > 0) return withMovedHint(uncoveredVerdict(scored.uncovered), { ...hintArgs, uncovered: scored.uncovered });
  return passVerdict({ judgedSize: judged.size, judgedCandidates: scored.judgedCandidates, skipped, lcovPath, exemptShell });
}

function withWaiver(verdict, waivedShell) {
  assert(Array.isArray(waivedShell), `withWaiver widened ${typeof waivedShell} shell files past the coverage requirement, and scoreDiffCoverage and scopeCheck each decide that list from --waiver-shell and judgeDiff's answer`);
  assert(typeof verdict?.verdict === "string", `withWaiver was handed ${JSON.stringify(verdict)} to widen, and only a verdict it can read the verdict of is one it can add a waiver to`);
  if (waivedShell.length === 0 || verdict.verdict !== "pass") return verdict;
  return { ...verdict, waivedShell, detail: `${verdict.detail}; waived (human-only lock off): no coverage requirement for ${waivedShell.join(", ")}` };
}

export function scoreDiffCoverage({ root, base, head = null, lcovPath, captureRoot = root, waiveShell = false, strand = null, movedFrom = [] }) {
  assert(typeof root === "string" && root.length > 0, `scoreDiffCoverage judged the diff of ${JSON.stringify(root)}, and runDiffcovCli hands it the --root it resolved`);
  assert(typeof base === "string" && base.length > 0, `scoreDiffCoverage judged the diff against the base ${JSON.stringify(base)}, which is where the landing's added lines are measured from`);
  assert(Array.isArray(movedFrom), `scoreDiffCoverage checked ${typeof movedFrom} declared Moved-from trailers against the landing, and its caller hands it the scorer's own list`);
  assert(typeof lcovPath === "string" && lcovPath.length > 0, `scoreDiffCoverage measured the added lines against the capture at ${JSON.stringify(lcovPath)}, and cliVerdict resolves the operator's --lcov against the root before calling`);
  const judgedDiff = judgeDiff({ root, base, head });
  const waived = waiveShell ? judgedDiff.shellFiles : [];
  const verdict = scoreJudged({ root, base, head, lcovPath, captureRoot, strand, movedFrom, judgedDiff: { ...judgedDiff, shellFiles: waiveShell ? [] : judgedDiff.shellFiles } });
  return withWaiver(verdict, waived);
}

function scoreJudged({ root, base, head, lcovPath, captureRoot, judgedDiff, strand, movedFrom }) {
  assert(typeof lcovPath === "string" && lcovPath.length > 0, `scoreJudged read the capture at ${JSON.stringify(lcovPath)}, and scoreDiffCoverage hands it the path cliVerdict resolved`);
  assert(judgedDiff.judged instanceof Map && Array.isArray(judgedDiff.shellFiles), `scoreJudged was handed the diff as ${JSON.stringify(Object.keys(judgedDiff))}, and judgeDiff answers a judged map, the shell and exempt lists and the skipped tally`);
  const basis = readLcovBasis(captureRoot, lcovPath);
  const { judged, shellFiles, exemptShell, skipped } = judgedDiff;
  if (judged.size === 0 && shellFiles.length === 0) return emptyDiffVerdict(skipped, basis.readable, exemptShell);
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
  assert(typeof root === "string" && root.length > 0, `scopeCheck walked ${JSON.stringify(root)} for the shell a landing touches, and runDiffcovCli hands it the --root it resolved`);
  assert(typeof base === "string" && base.length > 0, `scopeCheck judged the diff against the base ${JSON.stringify(base)}, which is where the diff's own added lines come from`);
  assert(typeof waiveShell === "boolean", `scopeCheck read ${JSON.stringify(waiveShell)} as the waiver for the human-only lock, and cliVerdict takes it from the AFK_HUMAN_ONLY setting`);
  const { judged, shellFiles, exemptShell } = judgeDiff({ root, base, head });
  const verdict = scopeCheckVerdict({ shellFiles: waiveShell ? [] : shellFiles, exemptShell, judged: { files: judged.size, lines: 0 } });
  return withWaiver(verdict, waiveShell ? shellFiles : []);
}

function cliFlags(argv) {
  assert(Array.isArray(argv), `cliFlags read ${typeof argv} as the command line, and runDiffcovCli hands it the process arguments after the script`);
  const get = (flag) => {
    assert(typeof flag === "string" && flag.startsWith("--"), `cliFlags looked for ${JSON.stringify(flag)} on the command line, and every flag it reads is a long one — a bare word would match the first argument that happens to equal it`);
    assert(Array.isArray(argv), `cliFlags read the value of ${flag} out of ${typeof argv}, which runCli handed it`);
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const flags = {
    root: get("--root"),
    base: get("--base"),
    head: get("--head") ?? null,
    lcov: get("--lcov"),
    json: get("--json"),
    strand: get("--strand") ?? null,
    scopeCheck: argv.includes("--scope-check"),
  };
  assert([flags.root, flags.base, flags.lcov, flags.json].every((v) => v === undefined || typeof v === "string"), `cliFlags read the flags as ${JSON.stringify([flags.root, flags.base, flags.lcov, flags.json])}, and runCli refuses on a flag that is not the next argument rather than on a value of another type`);
  return flags;
}

function writeVerdictFile(jsonPath, verdict) {
  assert(typeof jsonPath === "string" && jsonPath.length > 0, `writeVerdictFile staged the verdict at ${JSON.stringify(jsonPath)}, and runCli writes it only where the operator's --json names`);
  assert(typeof verdict === "object" && verdict !== null, `writeVerdictFile staged ${typeof verdict} as the verdict, and runDiffcovCli hands it cliVerdict's answer`);
  try {
    mkdirSync(resolve(jsonPath, ".."), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(verdict, null, 2) + "\n");
  } catch (e) {
    diffcovFail(`cannot write --json ${jsonPath}: ${e?.message ?? e}`);
  }
}

function cliVerdict({ root, base, head, lcovArg, scopeOnly, strand }) {
  assert(typeof root === "string" && root.length > 0, `cliVerdict ran the gate over ${JSON.stringify(root)}, and runDiffcovCli hands it the --root it resolved`);
  assert(scopeOnly || (typeof lcovArg === "string" && lcovArg.length > 0), `cliVerdict was asked to score the diff without a capture at ${JSON.stringify(lcovArg)}, and runCli refuses the command line before it gets here unless --scope-check says the capture is not needed`);
  const waiveShell = !afkKnobs().humanOnly.on;
  if (scopeOnly) return scopeCheck({ root, base, head, waiveShell });
  return scoreDiffCoverage({ root, base, head, waiveShell, strand, lcovPath: isAbsolute(lcovArg) ? lcovArg : resolve(root, lcovArg) });
}

function reportVerdict(verdict, scopeOnly) {
  assert(typeof verdict?.detail === "string", `reportVerdict printed ${JSON.stringify(verdict?.detail)} to the operator on both paths, and a verdict without a detail says nothing about what was measured`);
  assert(typeof scopeOnly === "boolean", `reportVerdict printed the re-run line for ${JSON.stringify(scopeOnly)}, and runCli passes whether --scope-check was on so the line it prints is one the operator can run`);
  if (verdict.verdict === "pass") {
    console.error(`diffcov: pass — ${verdict.detail}`);
    return 0;
  }
  assert(typeof verdict.repair === "string", `reportVerdict printed the repair of a ${JSON.stringify(verdict.kind)} refusal, and a refusal whose repair is not text tells the operator what to do only by its kind`);
  console.error(`diffcov: refuse (${verdict.kind}) — ${verdict.detail}`);
  console.error(`diffcov: repair — ${verdict.repair}`);
  console.error(
    `diffcov: re-run — node ${fileURLToPath(import.meta.url)} ${scopeOnly ? "--scope-check " : ""}--root <repo> --base <base> [--head <tree>]${scopeOnly ? "" : " --lcov <js-lcov.info>"} [--json <out>]`,
  );
  return 1;
}

export function runDiffcovCli(argv) {
  assert(Array.isArray(argv), `runDiffcovCli read ${typeof argv} as the command line, and its entry point hands it the process arguments after the script`);
  const { root: rootArg, base, head, lcov: lcovArg, json: jsonPath, scopeCheck: scopeOnly, strand } = cliFlags(argv);
  if (!rootArg || !base || (!scopeOnly && !lcovArg)) {
    console.error(usage());
    return 2;
  }
  const verdict = cliVerdict({ root: resolve(rootArg), base, head, lcovArg, scopeOnly, strand });
  assert(typeof verdict === "object" && verdict !== null, `runDiffcovCli printed and exited on ${JSON.stringify(verdict)}, and both the --json file and the boundary line are built from the verdict cliVerdict answered`);
  if (jsonPath) writeVerdictFile(jsonPath, verdict);
  console.log(JSON.stringify(verdict, null, 2));
  return reportVerdict(verdict, scopeOnly);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(runDiffcovCli(process.argv.slice(2)));
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    process.exit(e.code);
  }
}
