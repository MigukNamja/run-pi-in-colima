/**
 * spans.mjs — the comment-gate's text-measurement and span-emission helpers,
 * shared by every per-language scanner and by fix mode.
 *
 * Scanner state contract: a scanner carries {text, n, line, spans} — the
 * source, its length, the 1-based line at the cursor, and the spans found so
 * far. The push* emitters below append to `spans` and return the index just
 * past the consumed region, so a scanner's token step stays a pure
 * index-in/index-out hop.
 *
 * A span is {start, end, line, kind}: kind "comment" is the banned class;
 * "doc" (JSDoc), "shebang", and "directive" are the kept forms.
 */

import assert from "node:assert/strict";

export function lineBounds(text, index) {
  assert(typeof text === "string", `the line bounds were measured in ${typeof text}, not the source text — callers hand it the content a finding's span sits in`);
  assert(Number.isInteger(index) && index >= 0 && index <= text.length, `the bounds were measured at offset ${index} — a span offset sits inside the text, the end of it at the latest`);
  const start = text.lastIndexOf("\n", index - 1) + 1;
  let end = text.indexOf("\n", index);
  if (end < 0) end = text.length;
  assert(end >= start, `the line at offset ${index} bounds to [${start}, ${end}], which runs backwards — a line closes at or after the offset that opens it`);
  return [start, end];
}

export function leadingSpaces(s) {
  assert(typeof s === "string", `the indentation was measured in ${typeof s}, not a line — callers hand it the text a span's line starts with`);
  let k = 0;
  while (k < s.length && s[k] === " ") k++;
  assert(k === s.length || s[k] !== " ", `the indentation stopped at ${k} of the ${s.length}-unit line, yet the line still reads a space there — the walk stops at the first non-space or the end of the line`);
  return k;
}

export function clip(text, width = 80) {
  assert(typeof text === "string", `the finding was clipped from ${typeof text}, not the source text — callers hand it the span's line content`);
  assert(typeof width === "number" && width >= 2, `the clip was asked to cut at ${width} units — the clip reserves the last unit for the ellipsis, so it needs room for at least one character`);
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > width ? `${t.slice(0, width - 1)}…` : t;
}

export function normText(s) {
  assert(typeof s === "string", `the text was normalized from ${typeof s}, not a string — callers hand it the span's line content`);
  const t = s.replace(/\s+/g, " ").trim();
  assert(!/[\n\t\r]/.test(t), `the normalized text ${JSON.stringify(t)} still carries a line break or tab — the collapse joins every whitespace run to one space and trims the ends`);
  return t;
}

export function scanLines(text) {
  assert(typeof text === "string", `the lines were split from ${typeof text}, not the source text — callers hand it the content they scan line by line`);
  const lines = text.split("\n");
  const starts = [];
  let offset = 0;
  for (const raw of lines) {
    starts.push(offset);
    offset += raw.length + 1;
  }
  assert(starts.length === lines.length, `the split answered ${starts.length} offsets for ${lines.length} lines — walkLines indexes a line's offset and number one per line`);
  return { lines, starts };
}

export function walkLines(text, visit) {
  assert(typeof text === "string", `the walk covered ${typeof text}, not the source text — callers hand it the content they scan line by line`);
  assert(typeof visit === "function", `the walk was handed ${typeof visit}, not a visitor — callers pass the callback every line is visited through`);
  const { lines, starts } = scanLines(text);
  for (let li = 0; li < lines.length; li++) {
    visit(lines[li], starts[li], li + 1);
  }
}

export function pushRestOfLine(spans, rest, at, span) {
  assert(Array.isArray(spans), `the rest-of-line span was appended to ${typeof spans}, not the scanner's span list — callers hand it the list the lexer collects`);
  assert(typeof rest === "string" && Number.isInteger(at) && at >= 0, `the rest of the line at offset ${at} is ${typeof rest}, not text — the emitter records it as a span over [at, at + rest.length]`);
  assert(typeof span === "object" && span !== null && Number.isInteger(span.line) && typeof span.kind === "string", `the span being finished carries line ${JSON.stringify(span.line)} and kind ${JSON.stringify(span.kind)}, not a line-and-kind pair — pushRestOfLine copies them onto the new span`);
  spans.push({ start: at, end: at + rest.length, line: span.line, kind: span.kind });
}

export function tokenScan(text, extra, token) {
  assert(typeof text === "string", `the token walk scanned ${typeof text}, not the source text — callers hand it the content their language lexer reads`);
  assert(typeof token === "function" && extra !== null && typeof extra === "object", `the token walk was handed ${typeof token} with extras of ${typeof extra} — callers pass the token step and the state the walk extends`);
  const s = { text, n: text.length, line: 1, spans: [], prevSig: "", prevWord: "", ...extra };
  let i = text.startsWith("#!") ? pushShebang(s, 0) : 0;
  while (i < s.n) {
    const c = s.text[i];
    if (c === "\n") {
      s.line++;
      i++;
      s.prevSig = "";
      s.prevWord = "";
      if (s.onGap) s.onGap(s);
      continue;
    }
    if (isLexSpace(c)) {
      if (s.onGap) s.onGap(s);
      i++;
      continue;
    }
    i = token(s, i);
  }
  return s.spans;
}

export function isLexSpace(c) {
  assert(typeof c === "string", `the space test read ${typeof c}, not a character — the lexers hand it the code unit the cursor stands on`);
  assert(c.length <= 1, `the space test read ${JSON.stringify(c)}, wider than one code unit — a wider string matches no whitespace, and the word tracking the walk keeps would silently reset`);
  return c === " " || c === "\t" || c === "\r";
}

export function isLexWordChar(c) {
  assert(typeof c === "string", `the word test read ${typeof c}, not a character — the lexers hand it the code unit the cursor stands on`);
  assert(c.length <= 1, `the word test read ${JSON.stringify(c)}, wider than one code unit — a wider string tests the whole value against the word pattern instead of the character`);
  return /[A-Za-z0-9_$]/.test(c);
}

export function regexAllowedAfter(sig, word, keywords, blockedTail) {
  assert(typeof sig === "string" && typeof word === "string", `the heuristic was consulted with signature ${JSON.stringify(sig)} and word ${JSON.stringify(word)}, not the previous-significant-token pair — the lexers hand it what the token step recorded`);
  assert(keywords instanceof Set && blockedTail instanceof RegExp, `the heuristic was consulted with ${typeof keywords} and ${typeof blockedTail}, not the keyword set and blocked tail — each language carries its own pair`);
  if (sig === "") return true;
  if (sig === "word") return keywords.has(word);
  if (sig === "regex") return false;
  if (blockedTail.test(sig)) return false;
  if (sig === ".") return false;
  return true;
}

export function pushShebang(s, i) {
  assert(s.text[i] === "#", `the shebang was emitted at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the "#" that opens it — tokenScan and scanSh route a shebang here only at the opener`);
  assert(i === 0, `the shebang was emitted at offset ${i} — a shebang sits at the very start of the text, so the emitters are routed only at 0`);
  let j = s.text.indexOf("\n", i);
  if (j < 0) j = s.n;
  s.spans.push({ start: i, end: j, line: 1, kind: "shebang" });
  return j;
}

export function pushLineComment(s, i) {
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the line comment was emitted at offset ${i} of the ${s.n}-unit text — the lexers route an opener here only at a character inside the text`);
  assert(typeof s.line === "number" && s.line >= 1, `the comment was emitted on line ${s.line}, not a counted line — the emitters stamp the span with the scanner's 1-based line`);
  let j = s.text.indexOf("\n", i);
  if (j < 0) j = s.n;
  s.spans.push({ start: i, end: j, line: s.line, kind: "comment" });
  return j;
}

export function pushBlockComment(s, i) {
  assert(s.text[i] === "/", `the block comment was emitted at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the "/" that opens a block — jsSlash routes a block comment here only at the opener`);
  assert(s.text[i + 1] === "*", `the block comment's second character at offset ${i + 1} reads ${JSON.stringify(s.text[i + 1])}, not the "*" that makes it a block — jsSlash routes a block comment here only at "/*"`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the block comment was emitted at offset ${i} of the ${s.n}-unit text — the opener sits inside the text`);
  const isDoc = s.text[i + 2] === "*";
  const startLine = s.line;
  let j = s.text.indexOf("*/", i + 2);
  if (j < 0) j = s.n; else j += 2;
  for (let k = i; k < j; k++) if (s.text[k] === "\n") s.line++;
  s.spans.push({ start: i, end: j, line: startLine, kind: isDoc ? "doc" : "comment" });
  return j;
}
