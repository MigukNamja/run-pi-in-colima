import { readFileSync, realpathSync } from "node:fs";
import assert from "node:assert";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { classifyPath, isCandidateLine } from "./diffcovscope.mjs";
import { addedLinesByFile, gitChecked, lineTexts, parseLcovDA, twinMapFromTreeish } from "./diffcovdiff.mjs";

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
  assert(diffLines instanceof Map, `judgeDiffPaths was handed a diff of ${typeof diffLines} rather than a map of added lines — judgeDiff is its only caller and passes addedLinesByFile's answer straight in, so that call is the code to check`);
  assert(typeof skipped === "object", `judgeDiffPaths was handed a tally of ${typeof skipped} rather than an object to count into — judgeDiff builds that tally and answers it beside the judgement, so that tally is the code to check`);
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
  assert(typeof root === "string", `judgeDiff was asked to walk ${typeof root} rather than one tree — scoreDiffCoverage in diffcov.mjs passes the judged tree's root straight in, so that argument is the code to check`);
  assert(head === null || typeof head === "string", `judgeDiff was asked to walk the revision ${JSON.stringify(head)}, which is neither a treeish nor null for the worktree — scoreDiffCoverage passes the scorer's --head through, so that argument is the code to check`);
  const skipped = { nonCandidates: 0, outOfScope: 0, twinsRemapped: 0, exemptShell: 0, movedLines: 0 };
  const judgement = judgeDiffPaths(addedLinesByFile({ root, base, head }), twinMapFromTreeish(root, head), skipped);
  assert(judgement.judged instanceof Map, `judgeDiff answered judged files of ${typeof judgement.judged} rather than one map — judgeDiffPaths builds that map and nothing else fills it, so that call is the code to check`);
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
  assert(Array.isArray(lines), `candidateLineSet was handed the file's own ${typeof lines} rather than its lines — lineTexts is the only thing that produces that array and it always answers one, so the value read beside it is the code to check`);
  assert(diffLines instanceof Set, `candidateLineSet was handed ${typeof diffLines} rather than one file's added lines — candidateAndUncovered takes that set from the judged entry it is walking, so that entry is the code to check`);
  const set = new Set();
  for (const line of diffLines) {
    const text = lines[line - 1];
    if (text === undefined) { set.add(line); continue; }
    if (isCandidateLine(text)) set.add(line);
  }
  return set;
}

export function candidateAndUncovered({ root, head, judged, da, skipped, exempt = new Map() }) {
  assert(judged instanceof Map, `candidateAndUncovered was handed ${typeof judged} rather than the judged files — judgeDiff builds that map and diffcov.mjs hands it on, so that map is the code to check`);
  assert(da instanceof Map, `candidateAndUncovered was asked to measure against ${typeof da} rather than one capture — readLcovBasis parses the operator's --lcov into that map, so the capture it read is the code to check`);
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

export function readLcovBasis(captureRoot, lcovPath) {
  assert(typeof captureRoot === "string" && captureRoot.length > 0, `the capture is resolved under one named tree, got ${JSON.stringify(captureRoot)} — scoreJudged in diffcov.mjs hands it the tree the capture must sit under, the judged tree's root unless a caller names another`);
  assert(typeof lcovPath === "string" && lcovPath.length > 0, `the capture is one named path, got ${JSON.stringify(lcovPath)} — cliVerdict resolves the operator's --lcov against the root before calling`);
  const capture = resolve(captureRoot, lcovPath);
  let realRoot;
  let realCapture;
  try {
    realRoot = realpathSync(captureRoot);
    realCapture = realpathSync(capture);
  } catch {
    return { da: new Map(), readable: false };
  }
  const rel = relative(realRoot, realCapture);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { da: new Map(), readable: false };
  }
  let da;
  let text;
  try {
    text = readFileSync(realCapture, "utf8");
    da = parseLcovDA(text);
  } catch {
    return { da: new Map(), readable: false };
  }
  assert(typeof text === "string", `readLcovBasis read the capture ${JSON.stringify(capture)} as ${typeof text} rather than text — the read above answers anything else as unreadable, so the file it opened is the code to check`);
  assert(da instanceof Map, `readLcovBasis parsed the capture ${JSON.stringify(capture)} into ${typeof da} rather than one map of measured lines — parseLcovDA throws on anything else and the catch above turns that into unreadable, so that capture's text is the code to check`);
  return { da, readable: true };
}

export function foreignBasisInTree({ root, head, da, judged }) {
  assert(da instanceof Map, `foreignBasisInTree was asked to judge ${typeof da} rather than the capture's own paths — readLcovBasis parses that map and diffcov.mjs hands it here, so the capture is the code to check`);
  assert(judged instanceof Map, `foreignBasisInTree was asked to walk ${typeof judged} rather than the judged files — judgeDiff builds that map and diffcov.mjs hands it on, so that map is the code to check`);
  const listed = gitChecked(root, head === null ? ["ls-files", "-c"] : ["ls-tree", "-r", "--name-only", head]);
  const tracked = new Set(listed.split("\n").map((p) => p.replace(/\\/g, "/")));
  const foreignPaths = [...da.keys()].filter((path) => !tracked.has(path));
  const foreignContent = [...judged].map(([path, entry]) => foreignContentOf({ root, head, path, entry, counts: da.get(path) })).filter(Boolean);
  return { foreignPaths, foreignContent };
}

function allowedSpanOf({ root, head, path, twins = [] }) {
  assert(Array.isArray(twins), `allowedSpanOf was asked to widen the span by ${typeof twins} rather than a list of twin paths — foreignContentOf passes the judged entry's twinPaths, so that entry is the code to check`);
  let allowed = worktreeOrTreeLineCount(root, path, head);
  for (const twin of twins) {
    allowed = Math.max(allowed, worktreeOrTreeLineCount(root, twin, head));
  }
  assert(Number.isInteger(allowed), `allowedSpanOf counted the span of ${JSON.stringify(path)} as ${typeof allowed} lines rather than a count — worktreeOrTreeLineCount answers a line count for the file and for each of its twins, so that count is the code to check`);
  return allowed;
}

function foreignContentOf({ root, head, path, entry, counts }) {
  assert(counts === undefined || counts instanceof Map, `foreignContentOf was asked to count ${typeof counts} measured lines for ${JSON.stringify(path)} rather than a map or nothing — the caller takes that map from the capture's own paths, so the capture is the code to check`);
  if (!counts || counts.size === 0) return null;
  const allowed = allowedSpanOf({ root, head, path, twins: entry.twinPaths ?? [] });
  assert(Number.isInteger(allowed), `foreignContentOf was handed a span of ${typeof allowed} lines for ${JSON.stringify(path)} rather than a count — allowedSpanOf is the only thing that produces it, so that span is the code to check`);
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
