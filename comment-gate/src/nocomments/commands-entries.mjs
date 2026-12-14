/**
 * commands-entries.mjs — check mode's input entry builders: the selection
 * modes read different sources (--staged reads the index, --base diffs
 * against a merge base and reads the committed tree, whole-file reads the
 * worktree) but reduce to the same {path, content, ranges} entries, and fix
 * mode reuses the worktree reader for its targets. A mode's ranges and its
 * content come from one source: --base's from HEAD alone, so an uncommitted
 * edit can neither hide a committed comment nor shift its line (#2065).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { resolveLang, looksBinary } from "./lang.mjs";
import { git, nameStatusPaths } from "./git.mjs";
import { addedRangesFromDiff, revContents, stagedContents } from "./git-diff.mjs";
import { trackedInScope } from "./findings.mjs";

export function stagedEntries(root) {
  assert(typeof root === "string" && root !== "", `the staged entries were read under ${JSON.stringify(root)} — cmdCheck hands it repoRoot's answer`);
  const statuses = nameStatusPaths(["diff", "--cached", "--name-status", "-z"]);
  assert(Array.isArray(statuses), `the index diff answered ${typeof statuses}, not a list — every staged entry is built from one name-status record`);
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
  assert(typeof dst === "string" && dst !== "", `the staged entry was named ${JSON.stringify(dst)} — the index diff answers one path per record`);
  assert(Array.isArray(ranges), `the staged entry carries ${typeof ranges}, not a list of added ranges — the -U0 diff answers a list per path, or the empty list where none were added`);
  if (!resolveLang(dst)) return null;
  if (looksBinary(Buffer.from(content, "utf8"))) return null;
  return { path: dst, content, ranges };
}

export function baseEntries(base) {
  assert(typeof base === "string" && base !== "", `the base diff was taken against ${JSON.stringify(base)} — check --base hands it the user's ref`);
  const mb = git(["merge-base", base, "HEAD"]);
  if (mb.status !== 0) return { error: `cannot resolve merge-base with ${base}: ${mb.stderr.trim()}` };
  const mergeBase = mb.stdout.toString().trim();
  assert(mergeBase !== "", `git merge-base with ${base} answered no sha — every range and status below diffs against it`);
  const head = git(["rev-parse", "--verify", "HEAD"]);
  const tip = head.stdout.toString("utf8").trim();
  assert(head.status === 0 && tip !== "", `git rev-parse --verify HEAD failed (${head.stderr.trim()}) — the -U0 ranges and the content below read one tree, and a tip that will not resolve names none`);
  const statuses = nameStatusPaths(["diff", "--name-status", "-z", mergeBase, tip]);
  const ranges = addedRangesFromDiff(["diff", "-U0", mergeBase, tip]);
  const inScope = statuses.filter(({ dst }) => resolveLang(dst) !== null);
  const contents = revContents(tip, inScope.map(({ dst }) => dst));
  const entries = [];
  for (const { dst } of inScope) {
    const entry = contentEntry(dst, contents.get(dst), ranges.get(dst) || []);
    if (entry) entries.push(entry);
  }
  return { entries };
}

export function worktreeContents(root, paths) {
  assert(typeof root === "string" && root !== "", `the worktree contents were read under ${JSON.stringify(root)} — the callers hand it the tree root the paths resolve against`);
  assert(Array.isArray(paths), `the worktree contents were asked for ${typeof paths}, not a list — the callers hand it the paths the selection listed`);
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

function contentEntry(p, content, ranges) {
  assert(typeof p === "string" && p !== "", `the entry was named ${JSON.stringify(p)} — the selection lists the paths it reads`);
  assert(ranges === null || Array.isArray(ranges), `the entry carries ${typeof ranges}, not added ranges — callers hand it the diff's ranges, or null for a whole-file read`);
  if (!resolveLang(p)) return null;
  if (content === null) return null;
  if (looksBinary(Buffer.from(content, "utf8"))) return null;
  return { path: p, content, ranges };
}

export function fileEntries(opts, root) {
  assert(typeof root === "string" && root !== "", `the file entries were read under ${JSON.stringify(root)} — cmdCheck hands it repoRoot's answer`);
  assert(Array.isArray(opts.files), `the file entries were asked for ${JSON.stringify(opts.files)} — parseCheckArgs collects the non-flag argv words into that list`);
  const paths = opts.all ? trackedInScope(root) : opts.files.map((f) => relative(root, resolve(f)));
  const contents = worktreeContents(root, paths);
  const entries = [];
  for (const p of paths) {
    const entry = contentEntry(p, contents.get(p), null);
    if (entry) entries.push(entry);
  }
  return entries;
}
