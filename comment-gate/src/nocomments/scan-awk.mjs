/**
 * scan-awk.mjs — the awk lexer: double-quoted strings, `#` comments gated on
 * word starts, and regex literals (`/.../` allowed only where the previous
 * significant token permits — a keyword, a `)`, or a string — never after a
 * number or a closing bracket). Pinned differentially against real awk in
 * comment-gate/test/nocomments.test.mjs.
 */

import assert from "node:assert/strict";
import { isLexWordChar, pushLineComment, pushShebang, regexAllowedAfter, tokenScan } from "./spans.mjs";

const AWK_REGEX_KEYWORDS = new Set([
  "begin", "end", "function", "return", "if", "else", "while", "for", "do",
  "print", "printf", "getline", "next", "nextfile", "delete", "in", "exit",
]);

const AWK_BLOCKED_TAIL = /[0-9)\]'"}/]/;

export function scanAwk(text) {
  assert(typeof text === "string", `scanAwk reads ${typeof text}, not the file text — the registry hands it the content it read off the entry`);
  const spans = tokenScan(text, { atWordStart: true, onGap: awkGap }, awkToken);
  assert(spans.every((sp) => sp.start >= 0 && sp.end >= sp.start), `an awk span runs backwards — the token walk built it from an offset past the end of the text it scanned`);
  return spans;
}

function awkGap(s) {
  assert(typeof s.text === "string", `the gap fired on a state carrying ${typeof s.text}, not the source text — tokenScan builds the state around the text it scans`);
  assert(Number.isInteger(s.line) && s.line >= 1, `the gap found the line counter at ${s.line}, not a counted line — tokenScan counts it from 1 and only moves it forward`);
  s.atWordStart = true;
}

function awkToken(s, i) {
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the token step read at offset ${i} of the ${s.n}-unit text — tokenScan steps the text one index at a time, inside its length`);
  assert(typeof s.prevSig === "string" && typeof s.prevWord === "string", `the token step found the signature ${JSON.stringify(s.prevSig)}, not the previous-significant-token pair — awkSlash reads it to decide whether a slash opens a regex`);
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
  assert(s.text[i] === "#", `awkHash was dispatched at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a "#" — awkToken routes the hash character here only at "#"`);
  assert(typeof s.atWordStart === "boolean", `the comment gate carries atWordStart ${JSON.stringify(s.atWordStart)}, not a flag — an awk "#" is a comment only where a word starts`);
  if (s.atWordStart) return pushLineComment(s, i);
  s.atWordStart = false;
  s.prevSig = "#";
  return i + 1;
}

function awkQuoted(s, i) {
  assert(s.text[i] === '"', `the quoted body was scanned from offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the double quote that opens the string — awkToken routes a quote here only at the opener`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the string was opened at offset ${i} of the ${s.n}-unit text — the body walk steps it inside the text`);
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
  assert(s.text[i] === "/", `awkSlash was dispatched at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a slash — awkToken routes a slash here only at "/"`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the slash was read at offset ${i} of the ${s.n}-unit text — the token walk steps it inside the text`);
  if (!regexAllowedAfter(s.prevSig, s.prevWord.toLowerCase(), AWK_REGEX_KEYWORDS, AWK_BLOCKED_TAIL)) return awkNotRegex(s, i);
  const j = scanAwkRegexBody(s, i);
  if (j < 0) return awkNotRegex(s, i);
  s.atWordStart = false;
  s.prevSig = "regex";
  s.prevWord = "";
  return j;
}

function awkNotRegex(s, i) {
  assert(s.text[i] === "/", `awkNotRegex was routed at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the slash awkSlash turned down as a regex — a division slash advances one character`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the slash was read at offset ${i} of the ${s.n}-unit text — the token walk steps it inside the text`);
  s.atWordStart = false;
  s.prevSig = "/";
  return i + 1;
}

function scanAwkRegexBody(s, from) {
  assert(s.text[from] === "/", `the regex body was scanned from offset ${from}, which reads ${JSON.stringify(s.text[from])}, not the "/" that opens a regex — awkSlash routes a body here only at the slash`);
  assert(Number.isInteger(from) && from >= 0 && from < s.n, `the regex body was scanned from offset ${from} of the ${s.n}-unit text — the body walk steps it inside the text`);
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
  assert(Number.isInteger(j) && j >= 0 && j < s.n, `the class was scanned from offset ${j} of the ${s.n}-unit text — scanAwkRegexBody routes a class here only at the "[" it found inside the body`);
  assert(typeof s.text === "string", `the class scanned ${typeof s.text}, not the source text — the body walk carries the whole text into the class scan`);
  j++;
  while (j < s.n) {
    const ch = s.text[j];
    if (ch === "]" || ch === "\n") break;
    j += ch === "\\" ? 2 : 1;
  }
  return j;
}

function awkRegexFlagsEnd(s, j) {
  assert(Number.isInteger(j) && j >= 0 && j < s.n, `the flags were read from offset ${j} of the ${s.n}-unit text — the flag walk steps it inside the text`);
  assert(s.text[j] === "/", `the flags were read at offset ${j}, which reads ${JSON.stringify(s.text[j])}, not the closing slash — scanAwkRegexBody routes a regex here only at the slash that ends the body`);
  j++;
  while (j < s.n && /[a-zA-Z]/.test(s.text[j])) j++;
  return j;
}

function awkWord(s, i) {
  assert(isLexWordChar(s.text[i]), `the word was opened at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a word character — awkToken routes a word here only where isLexWordChar matches`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the word was opened at offset ${i} of the ${s.n}-unit text — the word end walks it inside the text`);
  let j = i;
  while (j < s.n && isLexWordChar(s.text[j])) j++;
  s.prevWord = s.text.slice(i, j);
  s.prevSig = "word";
  s.atWordStart = false;
  return j;
}
