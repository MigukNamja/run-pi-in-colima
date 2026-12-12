/**
 * fix.mjs — fix mode's construction half: buildFixed turns banned spans
 * into merged byte-range removals (whole-line, trailing, or exact mid-line
 * cut) and refuses @ts- directives outright. The verification half — the
 * re-scan and the per-language parser verdicts that gate every write —
 * lives in fix-verify.mjs and re-exports through here, so this module's
 * export surface (and the owner suite's import) stays stable.
 */

import { strict as assert } from "node:assert";
import { lineBounds } from "./spans.mjs";

export { verifyStripped, esbuildVerdict } from "./fix-verify.mjs";

function trimTrailingWsWithin(text, from, to) {
  assert(Number.isInteger(from) && from <= to, `trimTrailingWsWithin was handed [${from}, ${to}), which is not a forward walk through a ${text.length}-unit text — trailingRemoval passes the line's start and the comment's start`);
  let end = to;
  while (end > from && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  assert(end >= from && end <= to, `trimTrailingWsWithin stopped at ${end}, outside the [${from}, ${to}) it walked — it only walks the end left over spaces and tabs`);
  return end;
}

export function buildFixed(text, spans) {
  assert(typeof text === "string" && Array.isArray(spans), `buildFixed strips ${typeof spans} spans out of a ${typeof text} text — the scanner hands it the file's text and the banned spans it found in it`);
  const removals = spans.map((span) => removalFor(text, span));
  const fixed = applyRemovals(text, mergeRemovals(removals));
  assert(typeof fixed === "string", `buildFixed answered ${typeof fixed} after stripping ${spans.length} span(s) — stripping comments yields the file's text back`);
  return fixed;
}

function removalFor(text, span) {
  assert(Number.isInteger(span?.start) && span.start <= span.end, `removalFor cut the span ${JSON.stringify(span)} out of a ${text.length}-unit text — every span carries the offsets it was scanned at`);
  const snippet = text.slice(span.start, span.end);
  if (/^\/\/[ \t]*@ts-/.test(snippet)) {
    throw new Error(`refusing to strip a @ts- directive (semantic change): ${snippet.trim()}`);
  }
  const bounds = removalBounds(text, span);
  assert(bounds[0] <= bounds[1], `removalFor answered ${JSON.stringify(bounds)} for the span at ${span.start} — a removal runs forward through the text`);
  return bounds;
}

function removalBounds(text, span) {
  assert(Number.isInteger(span?.start) && Number.isInteger(span?.end), `removalBounds placed the span ${JSON.stringify(span)} in a ${text.length}-unit text — it reads the line the span's offsets fall on`);
  const [ls] = lineBounds(text, span.start);
  const [, leEnd] = lineBounds(text, Math.max(span.end - 1, span.start));
  const prefix = text.slice(ls, span.start);
  const suffix = text.slice(span.end, leEnd);
  let bounds = [span.start, span.end];
  if (prefix.trim() === "" && suffix.trim() === "") bounds = wholeLineRemoval(text, ls, leEnd);
  else if (suffix.trim() === "" && span.end >= leEnd) bounds = trailingRemoval(text, ls, span.start, leEnd);
  assert(bounds[0] >= ls && bounds[1] <= leEnd + 1, `removalBounds answered ${JSON.stringify(bounds)} for the span at ${span.start}, which falls on the line [${ls}, ${leEnd}) — the removal stays inside that line and its newline`);
  return bounds;
}

function wholeLineRemoval(text, ls, leEnd) {
  assert(ls <= leEnd && leEnd <= text.length, `wholeLineRemoval was handed the line [${ls}, ${leEnd}), which does not sit inside a ${text.length}-unit text — removalBounds passes the bounds lineBounds read off the span`);
  const lineEnd = text[leEnd] === "\n" ? leEnd + 1 : leEnd;
  assert(lineEnd === leEnd || lineEnd === leEnd + 1, `wholeLineRemoval ended the line at ${lineEnd} from ${leEnd} — it takes the newline only when the line has one`);
  return [ls, lineEnd];
}

function trailingRemoval(text, ls, spanStart, leEnd) {
  assert(ls <= spanStart && spanStart <= leEnd, `trailingRemoval was handed the comment at ${spanStart}, which does not sit inside the line [${ls}, ${leEnd}) of a ${text.length}-unit text — removalBounds passes the line's bounds and the span's start`);
  const bounds = [trimTrailingWsWithin(text, ls, spanStart), leEnd];
  assert(bounds[0] >= ls && bounds[0] <= spanStart && bounds[1] === leEnd, `trailingRemoval answered ${JSON.stringify(bounds)} for the comment at ${spanStart} — it walks the start back over the spaces and tabs, and keeps the line's end`);
  return bounds;
}

function mergeRemovals(removals) {
  assert(Array.isArray(removals), `mergeRemovals was handed ${typeof removals}, not the list of ranges — buildFixed passes the one pair of offsets removalFor answers per span`);
  removals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of removals) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  assert(
    merged.every((m, i) => m[0] <= m[1] && (i === 0 || m[0] > merged[i - 1][1])),
    `mergeRemovals left ${JSON.stringify(merged)} unsorted or overlapping out of ${removals.length} removal(s) — each range opens at or after the range before it closes`,
  );
  return merged;
}

function applyRemovals(text, merged) {
  assert(typeof text === "string" && Array.isArray(merged), `applyRemovals spliced ${typeof merged} removals out of a ${typeof text} text — the merged ranges are offsets into that text`);
  let kept = text.length;
  for (const [a, b] of merged) kept -= b - a;
  assert(kept >= 0 && kept <= text.length, `applyRemovals keeps ${kept} of the ${text.length} units in the text once ${merged.length} removal(s) come out — the ranges sit inside the file`);
  const units = new Uint16Array(kept);
  let at = 0;
  let pos = 0;
  for (const [a, b] of merged) {
    for (let i = pos; i < a; i += 1) units[at++] = text.charCodeAt(i);
    pos = b;
  }
  for (let i = pos; i < text.length; i += 1) units[at++] = text.charCodeAt(i);
  assert(at === kept, `applyRemovals filled ${at} of the ${kept} units it reserved — every kept unit lands in the buffer before the text is rebuilt`);
  return Buffer.from(units.buffer, units.byteOffset, units.byteLength).toString("utf16le");
}
