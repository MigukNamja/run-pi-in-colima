import { createHash } from "node:crypto";

export class UnparsableError extends Error {
  constructor(message, line) {
    super(message);
    this.line = line;
  }
}

export const normText = (s) => s.replace(/\s+/g, " ").trim();
export const sha256Hex = (s) => createHash("sha256").update(s, "utf8").digest("hex");

const JS_REGEX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
  "throw", "case", "do", "else", "yield", "await",
]);
const JS_BLOCKED_TAIL = /[0)\]'"`}.]/;
const REGEX_BLOCKED_SIGS = new Set(["", "word", "regex", "`", '"', "'"]);

const isDoubledOperator = (prevSig, prevSig2) =>
  (prevSig === "+" || prevSig === "-") && prevSig2 === prevSig;

export const regexAllowedAfter = (prevSig, prevWord, prevSig2) =>
  !REGEX_BLOCKED_SIGS.has(prevSig) &&
  !isDoubledOperator(prevSig, prevSig2) &&
  (JS_REGEX_KEYWORDS.has(prevWord) || !JS_BLOCKED_TAIL.test(prevSig));

/**
 * Same-length mask of everything that is not code: line/block comments
 * (JSDoc included), strings, template literals (with ${} recursion) and
 * regex literals. Masked characters become spaces; newlines survive, so
 * every offset and line number in the masked text is the original's.
 */
export function lineOfIdx(text, idx) {
  let line = 1;
  for (let k = 0; k < idx && k < text.length; k++) if (text[k] === "\n") line++;
  return line;
}

export const failAt = (text, why, idx) => {
  throw new UnparsableError(why, lineOfIdx(text, idx));
};

export function scanString(text, from, quote, fail) {
  const n = text.length;
  let k = from + 1;
  while (k < n) {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === quote) return k + 1;
    if (text[k] === "\n") fail(`unterminated ${quote === '"' ? "double" : "single"}-quoted string`, k);
    k++;
  }
  fail("unterminated string at end of file", from);
}

export function scanRegexBody(text, from) {
  const n = text.length;
  let inClass = false;
  let k = from + 1;
  while (k < n && text[k] !== "\n") {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === "[") inClass = true;
    else if (text[k] === "]") inClass = false;
    else if (text[k] === "/" && !inClass) {
      let j = k + 1;
      while (j < n && /[a-z]/.test(text[j])) j++;
      return j;
    }
    k++;
  }
  return -1;
}

export function skipComment(text, k, fail) {
  if (text[k + 1] === "/") {
    const end = text.indexOf("\n", k) < 0 ? text.length : text.indexOf("\n", k);
    return end;
  }
  const j = text.indexOf("*/", k + 2);
  if (j < 0) fail("unterminated block comment", k);
  return j + 2;
}

export function scanWord(text, k, state) {
  let j = k;
  while (j < text.length && /[A-Za-z0-9_$]/.test(text[j])) j++;
  state.word = text.slice(k, j);
  return j;
}

export const JS_WORDCHAR = /[A-Za-z0-9_$]/;
export const JS_WS = /\s/;
export const JS_QUOTES = new Set(["`", '"', "'"]);
