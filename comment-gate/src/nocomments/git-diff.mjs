/**
 * git-diff.mjs — the comment gate's -U0 diff range collection (with the
 * C-quoted header decode from git.mjs, #297) and the index-content reads:
 * one `cat-file --batch` over every requested path (#489), with the
 * per-path worktree fallback preserved for paths the batch cannot resolve
 * (unmerged entries) — the same trigger the per-path read used.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { git, unquoteCStyle } from "./git.mjs";

export function addedRangesFromDiff(diffArgs) {
  const r = git(diffArgs);
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  return collectAddedRanges(r.stdout.toString("utf8"));
}

function collectAddedRanges(diffOut) {
  const ranges = new Map();
  let current = null;
  for (const raw of diffOut.split("\n")) {
    current = addedRangeLine(ranges, current, raw);
  }
  return ranges;
}

function addedRangeLine(ranges, current, raw) {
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
  const m = raw.match(/^\+\+\+ (?:"b\/(.*)"|b\/(.+))$/);
  if (!m) return null;
  return m[1] !== undefined ? unquoteCStyle(m[1]) : m[2];
}

function addedHunkRange(raw) {
  const m = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
  if (!m) return null;
  const start = parseInt(m[1], 10);
  const count = m[2] === undefined ? 1 : parseInt(m[2], 10);
  if (count <= 0) return null;
  return [start, start + count - 1];
}

export function stagedContents(root, paths) {
  const unique = [...new Set(paths)];
  if (unique.length === 0) return new Map();
  const refs = unique.map((p) => `:${p}`);
  const r = git(["cat-file", "--batch"], { input: Buffer.from(`${refs.join("\n")}\n`, "utf8") });
  if (r.status !== 0) throw new Error(`git cat-file --batch failed: ${r.stderr.trim()}`);
  return withWorktreeFallback(root, parseBatchContents(unique, r.stdout));
}

function parseBatchContents(paths, batchOut) {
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
    const size = Number(header.slice(header.lastIndexOf(" ") + 1));
    if (!(size >= 0) || pos + size > batchOut.length) throw new Error("git cat-file --batch malformed response");
    contents.set(p, batchOut.toString("utf8", pos, pos + size));
    pos += size + 1;
  }
  return contents;
}

function withWorktreeFallback(root, contents) {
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
