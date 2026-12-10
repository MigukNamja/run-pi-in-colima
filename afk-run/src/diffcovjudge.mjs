import { readFileSync } from "node:fs";
import assert from "node:assert";
import { classifyPath, isCandidateLine } from "./diffcovscope.mjs";
import { addedLinesByFile, gitOut, lineTexts, parseLcovDA, twinMapFromTreeish } from "./diffcovdiff.mjs";

const SKIPPED_KINDS = new Set(["out", "excluded"]);

function remapTarget({ norm, added, twins, skipped }) {
  assert(typeof norm === "string", `a judged path arrives as a string, got ${typeof norm}`);
  assert(twins instanceof Map, `a twin path is remapped through the tree's twin map, got ${typeof twins}`);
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
  assert(judged instanceof Map, `a judged file lands in the caller's map, got ${typeof judged}`);
  assert(added instanceof Set, `a judged file's added lines arrive as a set, got ${typeof added}`);
  let entry = judged.get(target);
  if (!entry) judged.set(target, (entry = { diffLines: new Set(), twinPaths: [] }));
  if (target !== norm) entry.twinPaths.push(norm);
  for (const line of added) entry.diffLines.add(line);
}

export function judgeDiffPaths(diffLines, twins, skipped) {
  assert(diffLines instanceof Map, `the judged diff arrives as a map of added lines, got ${typeof diffLines}`);
  assert(typeof skipped === "object", `the tally arrives as an object, got ${typeof skipped}`);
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
  assert(typeof root === "string", `the judgement walks one tree, got ${typeof root}`);
  assert(head === null || typeof head === "string", `the judgement walks one revision or the worktree, got ${typeof head}`);
  const skipped = { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0, movedLines: 0 };
  const judgement = judgeDiffPaths(addedLinesByFile({ root, base, head }), twinMapFromTreeish(root, head), skipped);
  assert(judgement.judged instanceof Map, `the judgement answers one map of judged files, got ${typeof judgement.judged}`);
  return { ...judgement, skipped };
}

function dropExempt(candidates, moved) {
  assert(candidates instanceof Set, `a moved line is dropped from one file's candidates, got ${typeof candidates}`);
  assert(moved === undefined || moved instanceof Set, `a moved file's lines arrive as a set or not at all, got ${typeof moved}`);
  let dropped = 0;
  for (const line of moved ?? []) if (candidates.delete(line)) dropped += 1;
  return dropped;
}

function candidateLineSet(lines, diffLines) {
  assert(Array.isArray(lines), `a candidate line is read from the file's own lines, got ${typeof lines}`);
  assert(diffLines instanceof Set, `a candidate set starts from one file's added lines, got ${typeof diffLines}`);
  const set = new Set();
  for (const line of diffLines) {
    const text = lines[line - 1];
    if (text === undefined) { set.add(line); continue; }
    if (isCandidateLine(text)) set.add(line);
  }
  return set;
}

export function candidateAndUncovered({ root, head, judged, da, skipped, exempt = new Map() }) {
  assert(judged instanceof Map, `the candidate walk reads the caller's judged files, got ${typeof judged}`);
  assert(da instanceof Map, `every judged file is measured against one capture, got ${typeof da}`);
  const uncovered = [];
  const unmeasuredFiles = [];
  let judgedCandidates = 0;
  for (const [path, entry] of judged) {
    const { diffLines } = entry;
    const texts = lineTexts(root, path, head);
    const candidates = candidateLineSet(texts, diffLines);
    skipped.movedLines += dropExempt(candidates, exempt.get(path));
    skipped.nonCandidates += diffLines.size - candidates.size;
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
  let da;
  let text;
  try {
    text = readFileSync(lcovPath, "utf8");
    da = parseLcovDA(text);
  } catch {
    return { da: new Map(), readable: false };
  }
  assert(typeof text === "string", `a capture is read as text, got ${typeof text}`);
  assert(da instanceof Map, `a capture is read as one map of measured lines, got ${typeof da}`);
  return { da, readable: true };
}

export function foreignBasisInTree({ root, head, da, judged }) {
  assert(da instanceof Map, `the foreign basis is judged against the capture's own paths, got ${typeof da}`);
  assert(judged instanceof Map, `the foreign basis walks the judged files, got ${typeof judged}`);
  const listed = gitOut(root, head === null ? ["ls-files", "-c"] : ["ls-tree", "-r", "--name-only", head]);
  const tracked = new Set(listed.split("\n").map((p) => p.replace(/\\/g, "/")));
  const foreignPaths = [...da.keys()].filter((path) => !tracked.has(path));
  const foreignContent = [...judged].map(([path, entry]) => foreignContentOf({ root, head, path, entry, counts: da.get(path) })).filter(Boolean);
  return { foreignPaths, foreignContent };
}

function allowedSpanOf({ root, head, path, twins = [] }) {
  assert(Array.isArray(twins), `a span is widened by a list of twin paths, got ${typeof twins}`);
  let allowed = worktreeOrTreeLineCount(root, path, head);
  for (const twin of twins) {
    allowed = Math.max(allowed, worktreeOrTreeLineCount(root, twin, head));
  }
  assert(Number.isInteger(allowed), `a span is a count of lines, got ${typeof allowed}`);
  return allowed;
}

function foreignContentOf({ root, head, path, entry, counts }) {
  assert(counts === undefined || counts instanceof Map, `a foreign basis counts one judged file's measured lines, got ${typeof counts}`);
  if (!counts || counts.size === 0) return null;
  const allowed = allowedSpanOf({ root, head, path, twins: entry.twinPaths ?? [] });
  assert(Number.isInteger(allowed), `a foreign basis is judged inside the file's span, got ${typeof allowed}`);
  if (allowed === 0) return null;
  const maxDa = Math.max(...counts.keys());
  if (maxDa <= allowed) return null;
  return `${path} (measured to line ${maxDa}, the judged tree's file has ${allowed})`;
}

function worktreeOrTreeLineCount(root, rel, head) {
  assert(typeof rel === "string", `a line count is asked for one named file, got ${typeof rel}`);
  const texts = lineTexts(root, rel, head);
  assert(Array.isArray(texts), `a line count counts a file's lines, got ${typeof texts}`);
  if (texts.length === 0) return 0;
  return texts[texts.length - 1] === "" ? texts.length - 1 : texts.length;
}
