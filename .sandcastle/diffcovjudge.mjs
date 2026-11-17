import { readFileSync } from "node:fs";
import { classifyPath, isCandidateLine } from "./diffcovscope.mjs";
import { gitOut, lineTexts, parseLcovDA } from "./diffcovdiff.mjs";

export function judgeDiffPaths(diffLines, twins, skipped) {
  const judged = new Map();
  const shellFiles = [];
  const exemptShell = [];
  const skippedKinds = new Set(["out", "excluded"]);
  for (const [path, added] of diffLines) {
    const norm = path.replace(/\\/g, "/");
    const cls = classifyPath(norm);
    if (skippedKinds.has(cls.kind)) {
      skipped.outOfScope += added.size;
      continue;
    }
    if (cls.kind === "exempt-shell") {
      exemptShell.push(norm);
      skipped.exemptShell += added.size;
      continue;
    }
    if (cls.kind === "shell") {
      shellFiles.push(norm);
      continue;
    }
    let target = norm;
    if (norm.startsWith(".sandcastle/")) {
      const mapped = twins.get(norm);
      if (!mapped) {
        skipped.outOfScope += added.size;
        continue;
      }
      target = mapped;
      skipped.twinsRemapped += added.size;
    }
    let entry = judged.get(target);
    if (!entry) judged.set(target, (entry = { diffLines: new Set(), twinPaths: [] }));
    if (target !== norm) entry.twinPaths.push(norm);
    for (const line of added) entry.diffLines.add(line);
  }
  return { judged, shellFiles, exemptShell };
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

export function candidateAndUncovered({ root, head, judged, da, skipped }) {
  const uncovered = [];
  const unmeasuredFiles = [];
  let judgedCandidates = 0;
  for (const [path, entry] of judged) {
    const texts = lineTexts(root, path, head);
    const candidates = candidateLineSet(texts, entry.diffLines);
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
