/**
 * scan-awk.mjs — the awk lexer: double-quoted strings, `#` comments gated on
 * word starts, and regex literals (`/.../` allowed only where the previous
 * significant token permits — a keyword, a `)`, or a string — never after a
 * number or a closing bracket). Pinned differentially against real awk in
 * comment-gate/test/nocomments.test.mjs.
 */

import { isLexWordChar, pushLineComment, pushShebang, regexAllowedAfter, tokenScan } from "./spans.mjs";

const AWK_REGEX_KEYWORDS = new Set([
  "begin", "end", "function", "return", "if", "else", "while", "for", "do",
  "print", "printf", "getline", "next", "nextfile", "delete", "in", "exit",
]);

const AWK_BLOCKED_TAIL = /[0-9)\]'"}/]/;

export function scanAwk(text) {
  return tokenScan(text, { atWordStart: true, onGap(s) { s.atWordStart = true; } }, awkToken);
}

function awkToken(s, i) {
  const c = s.text[i];
  if (c === "#") return awkHash(s, i);
  if (c === '"') return awkQuoted(s, i);
  if (c === "/") return awkSlash(s, i);
  if (isLexWordChar(c)) return awkWord(s, i);
  s.atWordStart = /[;,{(]/.test(c);
  s.prevWord = "";
  s.prevSig = c;
  return i + 1;
}

function awkHash(s, i) {
  if (s.atWordStart) return pushLineComment(s, i);
  s.atWordStart = false;
  s.prevSig = "#";
  return i + 1;
}

function awkQuoted(s, i) {
  let j = i + 1;
  while (j < s.n && s.text[j] !== '"') {
    if (s.text[j] === "\\") {
      j += 2;
      continue;
    }
    if (s.text[j] === "\n") s.line++;
    j++;
  }
  s.atWordStart = false;
  s.prevSig = '"';
  s.prevWord = "";
  return j < s.n ? j + 1 : s.n;
}

function awkSlash(s, i) {
  if (!regexAllowedAfter(s.prevSig, s.prevWord.toLowerCase(), AWK_REGEX_KEYWORDS, AWK_BLOCKED_TAIL)) return awkNotRegex(s, i);
  const j = scanAwkRegexBody(s, i);
  if (j < 0) return awkNotRegex(s, i);
  s.atWordStart = false;
  s.prevSig = "regex";
  s.prevWord = "";
  return j;
}

function awkNotRegex(s, i) {
  s.atWordStart = false;
  s.prevSig = "/";
  return i + 1;
}

function scanAwkRegexBody(s, from) {
  let j = from + 1;
  while (j < s.n) {
    if (s.text[j] === "\\") {
      j += 2;
      continue;
    }
    if (s.text[j] === "\n") return -1;
    if (s.text[j] === "[") {
      j = awkRegexClass(s, j);
      continue;
    }
    if (s.text[j] === "/") return awkRegexFlagsEnd(s, j);
    j++;
  }
  return -1;
}

function awkRegexClass(s, j) {
  j++;
  while (j < s.n && s.text[j] !== "]" && s.text[j] !== "\n") {
    if (s.text[j] === "\\") j++;
    j++;
  }
  return j;
}

function awkRegexFlagsEnd(s, j) {
  j++;
  while (j < s.n && /[a-zA-Z]/.test(s.text[j])) j++;
  return j;
}

function awkWord(s, i) {
  let j = i;
  while (j < s.n && isLexWordChar(s.text[j])) j++;
  s.prevWord = s.text.slice(i, j);
  s.prevSig = "word";
  s.atWordStart = false;
  return j;
}
