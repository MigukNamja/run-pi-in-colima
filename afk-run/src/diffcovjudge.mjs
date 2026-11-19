import { readFileSync } from "node:fs";
import { classifyPath, isCandidateLine } from "./diffcovscope.mjs";
import { addedLinesByFile, gitOut, lineTexts, parseLcovDA, twinMapFromTreeish } from "./diffcovdiff.mjs";

const SKIPPED_KINDS = new Set(["out", "excluded"]);

function remapTarget({ norm, added, twins, skipped }) {
  if (!norm.startsWith(".sandcastle/")) return norm;
  const mapped = twins.get(norm);
  if (!mapped) {
    skipped.outOfScope += added.size;
    return null;
  }
  skipped.twinsRemapped += added.size;
  return mapped;
}

function addJudged(judged, target, norm, added) {
  let entry = judged.get(target);
  if (!entry) judged.set(target, (entry = { diffLines: new Set(), twinPaths: [] }));
  if (target !== norm) entry.twinPaths.push(norm);
  for (const line of added) entry.diffLines.add(line);
}

export function judgeDiffPaths(diffLines, twins, skipped) {
  const judged = new Map();
  const shellFiles = [];
  const exemptShell = [];
  for (const [path, added] of diffLines) {
    const norm = path.replace(/\\/g, "/");
    const { kind } = classifyPath(norm);
    if (SKIPPED_KINDS.has(kind)) skipped.outOfScope += added.size;
    else if (kind === "exempt-shell") {
      exemptShell.push(norm);
      skipped.exemptShell += added.size;
    } else if (kind === "shell") shellFiles.push(norm);
    else {
      const target = remapTarget({ norm, added, twins, skipped });
      if (target) addJudged(judged, target, norm, added);
    }
  }
  return { judged, shellFiles, exemptShell };
}

export function judgeDiff({ root, base, head }) {
  const skipped = { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0, movedLines: 0 };
  const judgement = judgeDiffPaths(addedLinesByFile({ root, base, head }), twinMapFromTreeish(root, head), skipped);
  return { ...judgement, skipped };
}

function dropExempt(candidates, moved) {
  let dropped = 0;
  for (const line of moved ?? []) if (candidates.delete(line)) dropped += 1;
  return dropped;
}

function candidateLineSet(lines, diffLines) {
  const set = new Set();
  for (const line of diffLines) {
    const text = lines[line - 1];
    if (text === undefined) { set.add(line); continue; }
    if (isCandidateLine(text)) set.add(line);
  }
  return set;
}

export function candidateAndUncovered({ root, head, judged, da, skipped, exempt = new Map() }) {
  const uncovered = [];
  const unmeasuredFiles = [];
  let judgedCandidates = 0;
  for (const [path, entry] of judged) {
    const texts = lineTexts(root, path, head);
    const candidates = candidateLineSet(texts, entry.diffLines);
    skipped.movedLines += dropExempt(candidates, exempt.get(path));
    skipped.nonCandidates += entry.diffLines.size - candidates.size;
    judgedCandidates += candidates.size;
    const counts = da.get(path);
    if (!counts || counts.size === 0) {
      unmeasuredFiles.push(path);
      continue;
    }
    for (const line of [...candidates].sort((a, b) => a - b)) {
      const count = counts.get(line);
      if (count === undefined || count < 1) uncovered.push(`${path}:${line}`);
    }
  }
  return { uncovered, unmeasuredFiles, judgedCandidates };
}

export function readLcovBasis(lcovPath) {
  try {
    return { da: parseLcovDA(readFileSync(lcovPath, "utf8")), readable: true };
  } catch {
    return { da: new Map(), readable: false };
  }
}

export function foreignBasisInTree({ root, head, da, judged }) {
  const listed = gitOut(root, head === null ? ["ls-files", "-c"] : ["ls-tree", "-r", "--name-only", head]);
  const tracked = new Set(listed.split("\n").map((p) => p.replace(/\\/g, "/")));
  const foreignPaths = [...da.keys()].filter((path) => !tracked.has(path));
  const foreignContent = [...judged].map(([path, entry]) => foreignContentOf({ root, head, path, entry, counts: da.get(path) })).filter(Boolean);
  return { foreignPaths, foreignContent };
}

function allowedSpanOf({ root, head, path, twins = [] }) {
  let allowed = worktreeOrTreeLineCount(root, path, head);
  for (const twin of twins) {
    allowed = Math.max(allowed, worktreeOrTreeLineCount(root, twin, head));
  }
  return allowed;
}

function foreignContentOf({ root, head, path, entry, counts }) {
  if (!counts || counts.size === 0) return null;
  const allowed = allowedSpanOf({ root, head, path, twins: entry.twinPaths ?? [] });
  if (allowed === 0) return null;
  const maxDa = Math.max(...counts.keys());
  if (maxDa <= allowed) return null;
  return `${path} (measured to line ${maxDa}, the judged tree's file has ${allowed})`;
}

function worktreeOrTreeLineCount(root, rel, head) {
  const texts = lineTexts(root, rel, head);
  if (texts.length === 0) return 0;
  return texts[texts.length - 1] === "" ? texts.length - 1 : texts.length;
}
