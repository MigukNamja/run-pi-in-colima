import assert from "node:assert/strict";
import { decodeSidePath } from "../../../comment-gate/src/nocomments/git.mjs";

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const FILE_HEADER_START_RE = /^diff --git /;
const ADDED_HEADER_RE = /^\+\+\+ (.*)$/;
const FILE_HEADER_RE = /^diff --git /;
const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const DELETED = "\u0000/dev/null";
const NAME_LINES = [[/^rename to (.*)$/, ""], [/^\+\+\+ (.*)$/, "b/"], [/^--- (.*)$/, "a/"]];

function oldTrackHunk(out, raw, state) {
  assert(typeof raw === "string", `trackHunk reads ${typeof raw} as one line of the diff, and runPadding hands it the split of git's own output`);
  if (FILE_HEADER_START_RE.test(raw)) {
    state.file = null;
    return;
  }
  if (raw === "+++ /dev/null") {
    state.file = null;
    state.line = null;
    return;
  }
  const header = raw.match(ADDED_HEADER_RE);
  const file = header === null ? null : decodeSidePath(header[1], "b/");
  if (file !== null) {
    state.file = file;
    state.line = null;
    out.set(file, new Set());
    return;
  }
  const h = HUNK.exec(raw);
  if (h) {
    state.line = Number(h[1]);
    return;
  }
  if (!raw.startsWith("+")) return;
  assert(typeof state.file === "string", `trackHunk read the added line ${JSON.stringify(raw)} under no readable "+++ b/<path>" header, so the assertions on it would be judged nowhere and the run would report a clean verdict over a file it never registered (#2146: a path git C-quotes because core.quotePath is at its default, a name padded with a trailing TAB, or a config that rewrites the prefix)`);
  assert(Number.isInteger(state.line), `trackHunk counted an added line at ${state.line}, which is not a line number, so the assertion it records lands on a line the diff never touched`);
  out.get(state.file).add(state.line);
  state.line += 1;
}

export function oldAddedLines(diffText) {
  assert(typeof diffText === "string", `addedLines reads ${typeof diffText} as the -U0 diff of the commits under review, and there is no diff to walk`);
  const out = new Map();
  const state = { file: null, line: null };
  const split = diffText.split("\n");
  for (let i = 0; i < split.length; i += 1) oldTrackHunk(out, split[i], state);
  for (const [path, lines] of out) {
    for (const line of lines) {
      assert(line >= 1, `addedLines recorded line ${line} of ${path} as added, and a line number below 1 means the hunk header did not parse, so real assertions are judged against the wrong lines`);
    }
  }
  return out;
}

function oldNamedAt(line) {
  assert(typeof line === "string", `namedAt reads one line of git's diff and was handed ${typeof line}; parseHunks splits the diff on newlines, so every line it sees is a string`);
  if (line === "+++ /dev/null") return DELETED;
  const hit = NAME_LINES.find(([re]) => re.test(line));
  if (hit === undefined) return null;
  const path = decodeSidePath(line.match(hit[0])[1], hit[1]);
  assert(path !== "", `the name line ${JSON.stringify(line)} decoded to the empty path; changedTestFiles reads the blob of every keyed path at the head under review, and an empty one names the index rather than a file`);
  return path;
}

function oldHunkAt(line) {
  assert(typeof line === "string", `hunkAt reads one line of git's diff and was handed ${typeof line}`);
  const m = line.match(HUNK_HEADER_RE);
  if (!m) return null;
  const hunk = { c: Number(m[1]), d: m[2] === undefined ? 1 : Number(m[2]) };
  assert(Number.isInteger(hunk.c) && Number.isInteger(hunk.d) && hunk.d >= 0 && (hunk.c >= 1 || (hunk.c === 0 && hunk.d === 0)), `the hunk header ${JSON.stringify(line)} reads as start ${hunk.c} over ${hunk.d} line(s); blockInScope compares both against a block's line in the file at head, and a start below 1 that is not the +0,0 of a deletion-only hunk compares false against every block, which quietly puts the block out of scope — a deletion-only hunk removes lines that hold no position in the head file at all, so anchoring it at 0 and letting it match no block is the honest reading, while a start of 0 carrying lines is a header this scanner cannot make sense of`);
  return hunk;
}

export function oldParseHunks(diffText) {
  assert(typeof diffText === "string", `parseHunks reads the diff git wrote and was handed ${typeof diffText}; its caller passes gitOrDie's stdout`);
  const files = new Map();
  const sections = [];
  let current = null;
  for (const line of diffText.split("\n")) {
    if (FILE_HEADER_RE.test(line)) {
      current = { path: null, hunks: [], deleted: false };
      sections.push(current);
      continue;
    }
    if (current === null) continue;
    const named = current.hunks.length === 0 ? oldNamedAt(line) : null;
    if (named === DELETED) {
      current.deleted = true;
    } else if (named !== null) {
      files.delete(current.path);
      current.path = named;
      files.set(named, current);
    } else {
      const hunk = oldHunkAt(line);
      if (hunk !== null) {
        current.hunks.push(hunk);
      } else if (/^@@ /.test(line)) {
        throw new Error(`unparsable hunk header: ${line}`);
      }
    }
  }
  const hunkBearing = sections.filter((s) => s.hunks.length > 0);
  assert(hunkBearing.every((s) => s.path !== null), `${hunkBearing.length} file block(s) of this diff were read, and one of them carries hunks under no readable name line (--- , +++ or "rename to"), so the changed file it holds is keyed nowhere and the scan would report zero changed test files over a diff it could not follow (#2146: a header this parser cannot decode, or a config that rewrites its shape)`);
  assert([...files.values()].every((f) => typeof f.path === "string" && Array.isArray(f.hunks)), `parseHunks collected ${files.size} file(s), one of which carries no path or no hunks array; changedTestFiles filters on both and a missing one drops the file from the scan`);
  return files;
}

function oldDiffFileHeader(raw) {
  assert(typeof raw === "string", `the file header was read from ${typeof raw}; a diff line is text`);
  const m = raw.match(ADDED_HEADER_RE);
  if (m === null) return null;
  const path = decodeSidePath(m[1], "b/");
  assert(path !== "", `the +++ line ${JSON.stringify(raw)} named the empty b-side, so the ranges would key every added line under a path no blob carries`);
  return path;
}

function oldAddedHunkRange(raw) {
  assert(typeof raw === "string", `the hunk range was read from ${typeof raw}; a diff line is text`);
  const m = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
  if (!m) return null;
  const start = parseInt(m[1], 10);
  const count = m[2] === undefined ? 1 : parseInt(m[2], 10);
  if (count <= 0) return null;
  const range = [start, start + count - 1];
  assert(range[1] >= range[0], `the hunk ${JSON.stringify(raw)} added ${count} lines opening at ${start}; the range closes at or after the line it opens at`);
  return range;
}

function oldAddedRangeLine(ranges, current, raw) {
  assert(ranges instanceof Map, `the ranges for ${JSON.stringify(raw)} are grouped under a path`);
  assert(current === null || ranges.has(current), `the file carried from the line above, ${JSON.stringify(current)}, is a path the diff already opened`);
  if (FILE_HEADER_START_RE.test(raw)) return { current: null, orphan: false };
  const file = oldDiffFileHeader(raw);
  if (file !== null) {
    if (!ranges.has(file)) ranges.set(file, []);
    return { current: file, orphan: false };
  }
  const hunk = oldAddedHunkRange(raw);
  if (hunk === null) return { current, orphan: false };
  if (current === null) return { current, orphan: true };
  ranges.get(current).push(hunk);
  return { current, orphan: false };
}

export function oldCollectAddedRanges(diffOut) {
  assert(typeof diffOut === "string", `the ranges were collected from ${typeof diffOut}; the diff arrives as text`);
  const ranges = new Map();
  assert(ranges instanceof Map, `the walk groups added lines under ${typeof ranges} instead of the path-to-ranges map collectAddedRanges opens`);
  assert(typeof diffOut === "string", `the walk read ${typeof diffOut} instead of the diff text collectAddedRanges was given`);
  let current = null;
  let orphaned = 0;
  const split = diffOut.split("\n");
  for (let i = 0; i < split.length; i += 1) {
    const step = oldAddedRangeLine(ranges, current, split[i]);
    current = step.current;
    if (step.orphan) orphaned += 1;
  }
  assert(current === null || ranges.has(current), `the walk ended on the file ${JSON.stringify(current)}, which is no path it opened in the ranges`);
  assert(Number.isInteger(orphaned) && orphaned >= 0, `the walk counted ${orphaned} orphaned hunks, which is no count of lines`);
  assert(orphaned === 0, `${orphaned} added-line hunk(s) landed under no readable "+++ b/<path>" header inside their own file block, so those added lines belong to no path the ranges hold — the header is not the shape this parser reads (#2062: a name git pads with a trailing TAB, or a config that rewrites the prefix), and a gate that could not read a diff used to answer clean`);
  assert(current === null || ranges.has(current), `the last file the diff opened, ${JSON.stringify(current)}, is among the ${ranges.size} paths the ranges hold`);
  return ranges;
}
