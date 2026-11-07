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

export function lineBounds(text, index) {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  let end = text.indexOf("\n", index);
  if (end < 0) end = text.length;
  return [start, end];
}

export function leadingSpaces(s) {
  let k = 0;
  while (k < s.length && s[k] === " ") k++;
  return k;
}

export function clip(text, width = 80) {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > width ? `${t.slice(0, width - 1)}…` : t;
}

export function normText(s) {
  return s.replace(/\s+/g, " ").trim();
}

export function scanLines(text) {
  const lines = text.split("\n");
  const starts = [];
  let offset = 0;
  for (const raw of lines) {
    starts.push(offset);
    offset += raw.length + 1;
  }
  return { lines, starts };
}

export function walkLines(text, visit) {
  const { lines, starts } = scanLines(text);
  for (let li = 0; li < lines.length; li++) {
    visit(lines[li], starts[li], li + 1);
  }
}

export function pushRestOfLine(spans, rest, at, span) {
  spans.push({ start: at, end: at + rest.length, line: span.line, kind: span.kind });
}

export function tokenScan(text, extra, token) {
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
  return c === " " || c === "\t" || c === "\r";
}

export function isLexWordChar(c) {
  return /[A-Za-z0-9_$]/.test(c);
}

export function regexAllowedAfter(sig, word, keywords, blockedTail) {
  if (sig === "") return true;
  if (sig === "word") return keywords.has(word);
  if (sig === "regex") return false;
  if (blockedTail.test(sig)) return false;
  if (sig === ".") return false;
  return true;
}

export function pushShebang(s, i) {
  let j = s.text.indexOf("\n", i);
  if (j < 0) j = s.n;
  s.spans.push({ start: i, end: j, line: 1, kind: "shebang" });
  return j;
}

export function pushLineComment(s, i) {
  let j = s.text.indexOf("\n", i);
  if (j < 0) j = s.n;
  s.spans.push({ start: i, end: j, line: s.line, kind: "comment" });
  return j;
}

export function pushBlockComment(s, i) {
  const isDoc = s.text[i + 2] === "*";
  const startLine = s.line;
  let j = s.text.indexOf("*/", i + 2);
  if (j < 0) j = s.n; else j += 2;
  for (let k = i; k < j; k++) if (s.text[k] === "\n") s.line++;
  s.spans.push({ start: i, end: j, line: startLine, kind: isDoc ? "doc" : "comment" });
  return j;
}
