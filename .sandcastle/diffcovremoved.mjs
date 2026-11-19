import { gitOut, lineTexts } from "./diffcovdiff.mjs";
import { makeSource } from "./diffcovmoved.mjs";

function hunkOld(raw) {
  const m = /^@@ -(\d+)(?:,(\d+))? \+/.exec(raw);
  if (!m) return null;
  const start = Number.parseInt(m[1], 10);
  const count = m[2] === undefined ? 1 : Number.parseInt(m[2], 10);
  return { start, count };
}

function oldPathOf(raw) {
  return raw.slice(4) === "/dev/null" ? null : raw.slice(6).trim();
}

function recordHunk(byFile, path, raw) {
  const h = hunkOld(raw);
  if (!h) return;
  const set = byFile.get(path) ?? new Set();
  for (let i = 0; i < h.count; i++) set.add(h.start + i);
  byFile.set(path, set);
}

export function removedLinesByFile({ root, base, head = null }) {
  const out = gitOut(root, ["diff", "-U0", "--no-renames", base, ...(head === null ? [] : [head])]);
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
  const sources = [];
  for (const path of paths) {
    const gone = removed.get(path);
    if (!gone || gone.size === 0) continue;
    sources.push({ path, ...makeSource(lineTexts(root, path, base).join("\n"), gone) });
  }
  return sources;
}

export function addedTexts({ root, head, judged }) {
  const byFile = new Map();
  for (const path of [...judged.keys()].sort()) {
    const texts = lineTexts(root, path, head);
    const rows = [...judged.get(path).diffLines].sort((a, b) => a - b).filter((line) => texts[line - 1] !== undefined).map((line) => ({ line, text: texts[line - 1] }));
    byFile.set(path, rows);
  }
  return byFile;
}
