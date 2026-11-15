/**
 * scan-js-token.mjs — the JS lexer's token-level leaf: the regex-allowed
 * decision data (keyword set, blocked tail), the regex-literal body scanner
 * shared by the main token walk and the ${} interpolation walker, and the
 * identifier word-end helper.
 */

import { isLexWordChar } from "./spans.mjs";

export const JS_REGEX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
  "throw", "case", "do", "else", "yield", "await",
]);

export const JS_BLOCKED_TAIL = /[0-9)\]'"`}.]/;

export function jsWordEnd(text, i) {
  let j = i;
  while (j < text.length && isLexWordChar(text[j])) j++;
  return j;
}

export function scanJsRegexBody(s, from) {
  let inClass = false;
  let i = from + 1;
  while (i < s.n && s.text[i] !== "\n") {
    if (s.text[i] === "\\") {
      i += 2;
      if (s.text[i - 1] === "\n") return -1;
      continue;
    }
    inClass = jsRegexClass(s.text[i], inClass);
    if (s.text[i] === "/" && !inClass) return jsRegexFlagsEnd(s.text, i);
    i++;
  }
  return -1;
}

function jsRegexClass(c, inClass) {
  if (c === "[") return true;
  if (c === "]") return false;
  return inClass;
}

function jsRegexFlagsEnd(text, i) {
  let j = i + 1;
  while (j < text.length && /[a-z]/.test(text[j])) j++;
  return j;
}
