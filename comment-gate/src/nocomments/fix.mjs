/**
 * fix.mjs — fix mode's construction half: buildFixed turns banned spans
 * into merged byte-range removals (whole-line, trailing, or exact mid-line
 * cut) and refuses @ts- directives outright. The verification half — the
 * re-scan and the per-language parser verdicts that gate every write —
 * lives in fix-verify.mjs and re-exports through here, so this module's
 * export surface (and the owner suite's import) stays stable.
 */

import { lineBounds } from "./spans.mjs";

export { verifyStripped, esbuildVerdict } from "./fix-verify.mjs";

function trimTrailingWsWithin(text, from, to) {
  let end = to;
  while (end > from && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  return end;
}

export function buildFixed(text, spans) {
  const removals = spans.map((span) => removalFor(text, span));
  return applyRemovals(text, mergeRemovals(removals));
}

function removalFor(text, span) {
  const snippet = text.slice(span.start, span.end);
  if (/^\/\/[ \t]*@ts-/.test(snippet)) {
    throw new Error(`refusing to strip a @ts- directive (semantic change): ${snippet.trim()}`);
  }
  return removalBounds(text, span);
}

function removalBounds(text, span) {
  const [ls, le] = lineBounds(text, span.start);
  const [, leEnd] = lineBounds(text, Math.max(span.end - 1, span.start));
  const prefix = text.slice(ls, span.start);
  const suffix = text.slice(span.end, leEnd);
  if (prefix.trim() === "" && suffix.trim() === "") return wholeLineRemoval(text, ls, leEnd);
  if (suffix.trim() === "" && span.end >= leEnd) return trailingRemoval(text, ls, span.start, leEnd);
  return [span.start, span.end];
}

function wholeLineRemoval(text, ls, leEnd) {
  const lineEnd = text[leEnd] === "\n" ? leEnd + 1 : leEnd;
  return [ls, lineEnd];
}

function trailingRemoval(text, ls, spanStart, leEnd) {
  return [trimTrailingWsWithin(text, ls, spanStart), leEnd];
}

function mergeRemovals(removals) {
  removals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of removals) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

function applyRemovals(text, merged) {
  let out = "";
  let pos = 0;
  for (const [a, b] of merged) {
    out += text.slice(pos, a);
    pos = b;
  }
  out += text.slice(pos);
  return out;
}
