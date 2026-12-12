/**
 * git-diff.mjs — the comment gate's -U0 diff range collection (with the
 * C-quoted header decode from git.mjs, #297) and the index-content reads:
 * one `cat-file --batch` over every requested path (#489), with the
 * per-path worktree fallback preserved for paths the batch cannot resolve
 * (unmerged entries) — the same trigger the per-path read used.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { git, unquoteCStyle } from "./git.mjs";

const BATCH_HEADER_PREFIX_RE = /^[\s\S]* /;

export function addedRangesFromDiff(diffArgs) {
  assert(Array.isArray(diffArgs) && diffArgs.length > 0, `the added ranges were read from the git argv ${JSON.stringify(diffArgs)}; a diff call carries at least a subcommand`);
  const r = git(diffArgs);
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  assert(Buffer.isBuffer(r.stdout), `git ${diffArgs[0]} rode back ${typeof r.stdout}; a spawn's stdout arrives as bytes`);
  return collectAddedRanges(r.stdout.toString("utf8"));
}

function collectAddedRanges(diffOut) {
  assert(typeof diffOut === "string", `the ranges were collected from ${typeof diffOut}; the diff arrives as text`);
  const ranges = new Map();
  let current = null;
  for (const raw of diffOut.split("\n")) {
    current = addedRangeLine(ranges, current, raw);
  }
  assert(current === null || ranges.has(current), `the last file the diff opened, ${JSON.stringify(current)}, is among the ${ranges.size} paths the ranges hold`);
  return ranges;
}

function addedRangeLine(ranges, current, raw) {
  assert(ranges instanceof Map, `the ranges for ${JSON.stringify(raw)} are grouped under a path`);
  assert(current === null || ranges.has(current), `the file carried from the line above, ${JSON.stringify(current)}, is a path the diff already opened`);
  const file = diffFileHeader(raw);
  if (file !== null) {
    if (!ranges.has(file)) ranges.set(file, []);
    return file;
  }
  const hunk = addedHunkRange(raw);
  if (hunk !== null && current) ranges.get(current).push(hunk);
  return current;
}

function diffFileHeader(raw) {
  assert(typeof raw === "string", `the file header was read from ${typeof raw}; a diff line is text`);
  const m = raw.match(/^\+\+\+ (?:"b\/(.*)"|b\/(.+))$/);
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
  if (unique.length === 0) return new Map();
  const refs = unique.map((p) => `:${p}`);
  const r = git(["cat-file", "--batch"], { input: Buffer.from(`${refs.join("\n")}\n`, "utf8") });
  if (r.status !== 0) throw new Error(`git cat-file --batch failed: ${r.stderr.trim()}`);
  const contents = withWorktreeFallback(root, parseBatchContents(unique, r.stdout));
  assert(contents.size === unique.length, `the index read answered ${contents.size} of the ${unique.length} paths asked for`);
  return contents;
}

function parseBatchContents(paths, batchOut) {
  assert(Array.isArray(paths), `the batch response was asked to decode ${JSON.stringify(paths)}, which is not a list of paths; stagedContents passes the unique index paths it asked cat-file for`);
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
