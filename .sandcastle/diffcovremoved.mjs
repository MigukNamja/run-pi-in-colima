import assert from "node:assert/strict";
import { gitChecked, lineTexts } from "./diffcovdiff.mjs";
import { makeSource } from "./diffcovmoved.mjs";

function hunkOld(raw) {
  assert(typeof raw === "string", `hunkOld reads the old start out of ${JSON.stringify(raw)}, and removedLinesByFile calls it only on a diff line that starts with "@@ "`);
  const m = /^@@ -(\d+)(?:,(\d+))? \+/.exec(raw);
  if (!m) return null;
  const start = Number.parseInt(m[1], 10);
  const count = m[2] === undefined ? 1 : Number.parseInt(m[2], 10);
  assert(Number.isInteger(start) && Number.isInteger(count) && count >= 0, `hunkOld read the header ${JSON.stringify(raw)} as ${start} for ${count} old lines, and recordHunk files every number in that range as a removed line`);
  return { start, count };
}

function oldPathOf(raw) {
  assert(raw.startsWith("--- "), `oldPathOf cuts the pre-image path out of ${JSON.stringify(raw)} from a fixed offset, and removedLinesByFile calls it only on a line that starts with "--- "`);
  const out = raw.slice(4) === "/dev/null" ? null : raw.slice(6).trim();
  assert(out === null || out.length > 0, `oldPathOf read ${JSON.stringify(raw)} as the pre-image path ${JSON.stringify(out)}, and a header that names no file would file the hunk's removed lines under a blank path`);
  return out;
}

function recordHunk(byFile, path, raw) {
  assert(byFile instanceof Map, `recordHunk files the removed lines of ${JSON.stringify(path)} in ${typeof byFile}, and removedLinesByFile builds that map and answers it`);
  const h = hunkOld(raw);
  if (!h) return;
  const set = byFile.get(path) ?? new Set();
  for (let i = 0; i < h.count; i++) set.add(h.start + i);
  assert([...set].every((n) => Number.isInteger(n) && n >= 1), `recordHunk filed the header ${JSON.stringify(raw)} as the removed old lines ${JSON.stringify([...set])}, and sourcesFor hands that set to makeSource, which indexes it from line 1`);
  byFile.set(path, set);
}

export function removedLinesByFile({ root, base, head = null }) {
  assert(typeof root === "string" && root !== "", `removedLinesByFile diffed ${JSON.stringify(root)} against the base, and both callers pass the judged tree's root`);
  assert(head === null || typeof head === "string", `removedLinesByFile diffed against the revision ${JSON.stringify(head)}, which is neither a treeish nor null for the worktree — its two callers pass the scorer's --head through`);
  const out = gitChecked(root, ["diff", "-U0", "--no-renames", base, ...(head === null ? [] : [head])]);
  const byFile = new Map();
  let path = null;
  let header = false;
  for (const raw of out.split("\n")) {
    if (raw.startsWith("diff --git ")) [path, header] = [null, true];
    else if (header && raw.startsWith("--- ")) path = oldPathOf(raw);
    else if (raw.startsWith("@@ ")) {
      header = false;
      if (path) recordHunk(byFile, path, raw);
    }
  }
  return byFile;
}

export function sourcesFor({ root, base, paths, removed }) {
  assert(Array.isArray(paths), `sourcesFor read ${typeof paths} as the candidate source paths, and its two callers hand it a list built from the landing's trailers or from the removed map's own keys`);
  assert(removed instanceof Map, `sourcesFor skipped the paths that lost no lines against ${typeof removed}, and both callers take that map from removedLinesByFile`);
  const sources = [];
  for (const path of paths) {
    const gone = removed.get(path);
    if (!gone || gone.size === 0) continue;
    sources.push({ path, ...makeSource(lineTexts(root, path, base).join("\n"), gone) });
  }
  return sources;
}

export function addedTexts({ root, head, judged }) {
  assert(judged instanceof Map, `addedTexts read the judged files as ${typeof judged}, and judgeDiff builds that map of diff line sets and both callers hand it on`);
  assert(head === null || typeof head === "string", `addedTexts read the added lines out of the revision ${JSON.stringify(head)}, which is neither a treeish nor null for the worktree — its two callers pass the scorer's --head through`);
  const byFile = new Map();
  for (const path of [...judged.keys()].sort()) {
    const texts = lineTexts(root, path, head);
    const rows = [...judged.get(path).diffLines].sort((a, b) => a - b).filter((line) => texts[line - 1] !== undefined).map((line) => ({ line, text: texts[line - 1] }));
    byFile.set(path, rows);
  }
  return byFile;
}
