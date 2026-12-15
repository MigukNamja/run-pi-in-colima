/**
 * git-diff.mjs — the comment gate's -U0 diff range collection, carrying the
 * C-quoted header decode from git.mjs (#297), the GNU-patch TAB a padded name
 * arrives with (#2062), plus the content reads beside it: one `cat-file
 * --batch` over every requested path (#489), from the index (`--staged`, where
 * the per-path worktree fallback stays for paths the batch cannot resolve —
 * unmerged entries, the same trigger the per-path read used) or from a commit
 * tree (`--base`, where a path the committed range names must carry its bytes
 * in that tree: falling back to the work tree there lets an uncommitted edit
 * decide the verdict, #2065).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { nocommentsGit, pinnedDiffArgs, unquoteCStyle } from "./git.mjs";

const BATCH_HEADER_PREFIX_RE = /^[\s\S]* /;
const FILE_HEADER_START_RE = /^diff --git /;
const GNU_PATCH_NAME_TAB_RE = /\t$/;

export function addedRangesFromDiff(diffArgs) {
  assert(Array.isArray(diffArgs) && diffArgs.length > 0, `the added ranges were read from the git argv ${JSON.stringify(diffArgs)}; a diff call carries at least a subcommand`);
  const r = nocommentsGit(pinnedDiffArgs(diffArgs));
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  assert(Buffer.isBuffer(r.stdout), `git ${diffArgs[0]} rode back ${typeof r.stdout}; a spawn's stdout arrives as bytes`);
  return collectAddedRanges(r.stdout.toString("utf8"));
}

export function collectAddedRanges(diffOut) {
  assert(typeof diffOut === "string", `the ranges were collected from ${typeof diffOut}; the diff arrives as text`);
  const ranges = new Map();
  const walked = walkRanges(ranges, diffOut);
  assert(walked.orphaned === 0, `${walked.orphaned} added-line hunk(s) landed under no readable "+++ b/<path>" header inside their own file block, so those added lines belong to no path the ranges hold — the header is not the shape this parser reads (#2062: a name git pads with a trailing TAB, or a config that rewrites the prefix), and a gate that could not read a diff used to answer clean`);
  assert(walked.current === null || ranges.has(walked.current), `the last file the diff opened, ${JSON.stringify(walked.current)}, is among the ${ranges.size} paths the ranges hold`);
  return ranges;
}

function walkRanges(ranges, diffOut) {
  assert(ranges instanceof Map, `the walk groups added lines under ${typeof ranges} instead of the path-to-ranges map collectAddedRanges opens`);
  assert(typeof diffOut === "string", `the walk read ${typeof diffOut} instead of the diff text collectAddedRanges was given`);
  let current = null;
  let orphaned = 0;
  for (const raw of diffOut.split("\n")) {
    const step = addedRangeLine(ranges, current, raw);
    current = step.current;
    if (step.orphan) orphaned += 1;
  }
  assert(current === null || ranges.has(current), `the walk ended on the file ${JSON.stringify(current)}, which is no path it opened in the ranges`);
  assert(Number.isInteger(orphaned) && orphaned >= 0, `the walk counted ${orphaned} orphaned hunks, which is no count of lines`);
  return { current, orphaned };
}

function addedRangeLine(ranges, current, raw) {
  assert(ranges instanceof Map, `the ranges for ${JSON.stringify(raw)} are grouped under a path`);
  assert(current === null || ranges.has(current), `the file carried from the line above, ${JSON.stringify(current)}, is a path the diff already opened`);
  if (FILE_HEADER_START_RE.test(raw)) return { current: null, orphan: false };
  const file = diffFileHeader(raw);
  if (file !== null) {
    if (!ranges.has(file)) ranges.set(file, []);
    return { current: file, orphan: false };
  }
  const hunk = addedHunkRange(raw);
  if (hunk === null) return { current, orphan: false };
  if (current === null) return { current, orphan: true };
  ranges.get(current).push(hunk);
  return { current, orphan: false };
}

function diffFileHeader(raw) {
  assert(typeof raw === "string", `the file header was read from ${typeof raw}; a diff line is text`);
  const m = raw.replace(GNU_PATCH_NAME_TAB_RE, "").match(/^\+\+\+ (?:"b\/(.*)"|b\/(.+))$/);
  if (!m) return null;
  const path = m[1] !== undefined ? unquoteCStyle(m[1]) : m[2];
  assert(typeof path === "string", `the +++ line ${JSON.stringify(raw)} resolved to the path ${JSON.stringify(path)}`);
  return path;
}

function addedHunkRange(raw) {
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

export function stagedContents(root, paths) {
  assert(typeof root === "string" && root !== "", `the staged contents were read under the root ${JSON.stringify(root)}; it names the tree the index belongs to`);
  assert(Array.isArray(paths), `the staged contents were asked for ${JSON.stringify(paths)}; the caller passes the paths as an array`);
  const unique = [...new Set(paths)];
  const contents = withWorktreeFallback(root, batchRead(":", unique));
  assert(contents.size === unique.length, `the index read answered ${contents.size} of the ${unique.length} paths asked for`);
  return contents;
}

export function revContents(rev, paths) {
  assert(typeof rev === "string" && rev !== "", `the committed contents were read at the tree ${JSON.stringify(rev)}, which names none; the caller pins the sha every range below was diffed against`);
  assert(Array.isArray(paths), `the committed contents were asked for ${JSON.stringify(paths)}; the caller passes the paths as an array`);
  const contents = batchRead(`${rev}:`, [...new Set(paths)]);
  const missing = [...contents.keys()].filter((p) => contents.get(p) === null);
  assert(missing.length === 0, `the tree ${rev} carries no bytes for ${JSON.stringify(missing)}, and a path its own diff names is in that tree — reading the work tree for it would let an uncommitted edit decide the verdict (#2065)`);
  return contents;
}

function batchRead(refPrefix, unique) {
  assert(typeof refPrefix === "string" && refPrefix !== "", `batchRead was asked to resolve ${JSON.stringify(unique)} under the prefix ${JSON.stringify(refPrefix)}, which names no tree, so every path would read as a work-tree file rather than the bytes of the ref the caller diffed`);
  assert(Array.isArray(unique), `batchRead was asked for the bytes of ${JSON.stringify(unique)}, which is no list of paths to ask cat-file for`);
  if (unique.length === 0) return new Map();
  const refs = unique.map((p) => `${refPrefix}${p}`);
  const r = nocommentsGit(["cat-file", "--batch"], { input: Buffer.from(`${refs.join("\n")}\n`, "utf8") });
  if (r.status !== 0) throw new Error(`git cat-file --batch failed: ${r.stderr.trim()}`);
  const contents = parseBatchContents(unique, r.stdout);
  assert(unique.every((p) => contents.has(p)), `cat-file answered ${unique.filter((p) => !contents.has(p))} of the ${unique.length} refs batchRead asked it for, so a caller would read one path's bytes as another's`);
  return contents;
}

function parseBatchContents(paths, batchOut) {
  assert(Array.isArray(paths), `the batch response was asked to decode ${JSON.stringify(paths)}, which is not a list of paths; batchRead passes the unique paths it asked cat-file for`);
  assert(Buffer.isBuffer(batchOut), `the batch rode back ${typeof batchOut}; cat-file --batch answers in bytes`);
  const contents = new Map();
  let pos = 0;
  for (const p of paths) {
    const nl = batchOut.indexOf(0x0a, pos);
    if (nl < 0) throw new Error("git cat-file --batch ended early");
    const header = batchOut.toString("utf8", pos, nl);
    pos = nl + 1;
    if (header.endsWith(" missing")) {
      contents.set(p, null);
      continue;
    }
    const size = Number(header.replace(BATCH_HEADER_PREFIX_RE, ""));
    if (!(size >= 0) || pos + size > batchOut.length) throw new Error("git cat-file --batch malformed response");
    contents.set(p, batchOut.toString("utf8", pos, pos + size));
    pos += size + 1;
  }
  return contents;
}

function withWorktreeFallback(root, contents) {
  assert(contents instanceof Map, `the worktree fallback was handed ${typeof contents}, not the map of path to content; parseBatchContents decodes the batch into that map`);
  assert(typeof root === "string" && root !== "", `the unreadable path was to be read under the root ${JSON.stringify(root)}, which names no tree; stagedContents passes the work tree's directory`);
  for (const [p, got] of contents) {
    if (got !== null) continue;
    try {
      contents.set(p, readFileSync(join(root, p), "utf8"));
    } catch {
      throw new Error(`cannot read staged content for ${p}: absent from the index and unreadable in the worktree`);
    }
  }
  return contents;
}
