/**
 * commands-entries.mjs — check mode's input entry builders: the selection
 * modes read different sources (--staged reads the index, --base diffs
 * against a merge base, whole-file reads the worktree) but reduce to the
 * same {path, content, ranges} entries, and fix mode reuses the worktree
 * reader for its targets.
 */

import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { resolveLang, looksBinary } from "./lang.mjs";
import { git, nameStatusPaths } from "./git.mjs";
import { addedRangesFromDiff, stagedContents } from "./git-diff.mjs";
import { trackedInScope } from "./findings.mjs";

export function stagedEntries(root) {
  const statuses = nameStatusPaths(["diff", "--cached", "--name-status", "-z"]);
  const ranges = addedRangesFromDiff(["diff", "--cached", "-U0"]);
  const contents = stagedContents(root, statuses.map(({ dst }) => dst));
  const entries = [];
  for (const { dst } of statuses) {
    const entry = stagedEntry(dst, contents.get(dst), ranges.get(dst) || []);
    if (entry) entries.push(entry);
  }
  return entries;
}

function stagedEntry(dst, content, ranges) {
  if (!resolveLang(dst)) return null;
  if (looksBinary(Buffer.from(content, "utf8"))) return null;
  return { path: dst, content, ranges };
}

export function baseEntries(base, root) {
  const mb = git(["merge-base", base, "HEAD"]);
  if (mb.status !== 0) return { error: `cannot resolve merge-base with ${base}: ${mb.stderr.trim()}` };
  const mergeBase = mb.stdout.toString().trim();
  const statuses = nameStatusPaths(["diff", "--name-status", "-z", mergeBase, "HEAD"]);
  const ranges = addedRangesFromDiff(["diff", "-U0", mergeBase, "HEAD"]);
  const contents = worktreeContents(root, statuses.map(({ dst }) => dst));
  const entries = [];
  for (const { dst } of statuses) {
    const entry = worktreeEntry(dst, contents.get(dst), ranges.get(dst) || []);
    if (entry) entries.push(entry);
  }
  return { entries };
}

export function worktreeContents(root, paths) {
  const contents = new Map();
  for (const p of paths) {
    if (contents.has(p)) continue;
    try {
      contents.set(p, readFileSync(join(root, p), "utf8"));
    } catch {
      contents.set(p, null);
    }
  }
  return contents;
}

function worktreeEntry(p, content, ranges) {
  if (!resolveLang(p)) return null;
  if (content === null) return null;
  if (looksBinary(Buffer.from(content, "utf8"))) return null;
  return { path: p, content, ranges };
}

export function fileEntries(opts, root) {
  const paths = opts.all ? trackedInScope(root) : opts.files.map((f) => relative(root, resolve(f)));
  const contents = worktreeContents(root, paths);
  const entries = [];
  for (const p of paths) {
    const entry = worktreeEntry(p, contents.get(p), null);
    if (entry) entries.push(entry);
  }
  return entries;
}
