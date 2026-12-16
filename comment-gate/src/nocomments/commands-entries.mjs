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
import { nocommentsGit, nameStatusPaths } from "./git.mjs";
import { addedRangesFromDiff, revContents, stagedContents } from "./git-diff.mjs";
import { trackedInScope } from "./findings.mjs";

export function stagedEntries(root) {
  assert(typeof root === "string" && root !== "", `the staged entries were read under ${JSON.stringify(root)} — cmdCheck hands it repoRoot's answer`);
  const statuses = nameStatusPaths(["diff", "--cached", "--name-status", "-z"]);
  assert(Array.isArray(statuses), `the index diff answered ${typeof statuses}, not a list — every staged entry is built from one name-status record`);
  const ranges = addedRangesFromDiff(["diff", "--cached", "-U0"]);
  rangesMeetNames(statuses, ranges, "index");
  const contents = stagedContents(root, statuses.map(({ dst }) => dst));
  const entries = [];
  for (const { dst } of statuses) {
    const entry = stagedEntry(dst, contents.get(dst), ranges.get(dst) || []);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * The two halves of one diff must agree on every path they name. A ranges key
 * the name-status diff never reported is a header the parser read as a path
 * git did not: the -U0 header and the -z record stop meeting on one key, the
 * lookup below finds nothing, and the file's added lines are dropped as
 * out-of-range — a diff the gate mis-read answering the same as a clean one
 * (#2062). This is the check that does not depend on the header parser being
 * right about any particular shape, so it catches the shapes not yet seen.
 */
function rangesMeetNames(statuses, ranges, source) {
  assert(ranges instanceof Map, `the ranges were checked against the ${source} name-status list as ${typeof ranges}, not a map of path to added lines`);
  const named = new Set(statuses.map(({ dst }) => dst));
  const unnamed = [...ranges.keys()].filter((dst) => !named.has(dst));
  assert(unnamed.length === 0, `the -U0 diff parsed ${unnamed.length} path(s) the ${source} name-status diff never reported (${unnamed.slice(0, 5).map((p) => JSON.stringify(p)).join(", ")}${unnamed.length > 5 ? ", …" : ""}), so those added ranges belong to no entry check will read — the two halves of one diff disagree on a path, and #2062 is what that disagreement looked like when it answered clean`);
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
  const mb = nocommentsGit(["merge-base", base, "HEAD"]);
  if (mb.status !== 0) return { error: `cannot resolve merge-base with ${base}: ${mb.stderr.trim()}` };
  const mergeBase = mb.stdout.toString().trim();
  assert(mergeBase !== "", `git merge-base with ${base} answered no sha — every range and status below diffs against it`);
  const head = nocommentsGit(["rev-parse", "--verify", "HEAD"]);
  const tip = head.stdout.toString("utf8").trim();
  assert(head.status === 0 && tip !== "", `git rev-parse --verify HEAD failed (${head.stderr.trim()}) — the -U0 ranges and the content below read one tree, and a tip that will not resolve names none`);
  const statuses = nameStatusPaths(["diff", "--name-status", "-z", mergeBase, tip]);
  const ranges = addedRangesFromDiff(["diff", "-U0", mergeBase, tip]);
  rangesMeetNames(statuses, ranges, "base");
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
  const unreadable = [];
  for (const p of paths) {
    if (contents.get(p) === null && resolveLang(p)) unreadable.push(p);
    const entry = contentEntry(p, contents.get(p), null);
    if (entry) entries.push(entry);
  }
  if (unreadable.length > 0) return { error: unreadableError(unreadable) };
  return { entries };
}

function unreadableError(unreadable) {
  assert(Array.isArray(unreadable) && unreadable.length > 0, `the refusal was built for ${unreadable.length} unreadable path(s) — fileEntries calls it only where at least one named in-scope path could not be read`);
  assert(unreadable.every((p) => typeof p === "string" && p !== ""), `the refusal names ${JSON.stringify(unreadable)} — every path it lists came off the paths the selection listed, so each is a repo-relative path`);
  const shown = unreadable.slice(0, 5).map((p) => JSON.stringify(p)).join(", ");
  const rest = unreadable.length > 5 ? `, … (${unreadable.length} in total)` : "";
  return `cannot read ${shown}${rest} — a path check could not read is refused, never judged as clean`;
}
