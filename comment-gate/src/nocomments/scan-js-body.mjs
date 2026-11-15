/**
 * scan-js-body.mjs — the JS lexer's literal-body scanners: quoted strings,
 * template literals with their ${} recursion (the braces walker tracks
 * strings, templates, regexes and words inside an interpolation), and the
 * punctuation handler that decides regex-vs-division inside it.
 */

import { isLexSpace, isLexWordChar, pushBlockComment, pushLineComment, regexAllowedAfter } from "./spans.mjs";
import { JS_BLOCKED_TAIL, JS_REGEX_KEYWORDS, jsWordEnd, scanJsRegexBody } from "./scan-js-token.mjs";

export function scanJsStringBody(s, from, quote) {
  let i = from + 1;
  while (i < s.n) {
    const c = s.text[i];
    if (c === "\\") {
      if (s.text[i + 1] === "\n") s.line++;
      i += 2;
      continue;
    }
    if (c === quote) return i + 1;
    if (c === "\n") s.line++;
    i++;
  }
  return s.n;
}

export function scanJsTemplateBody(s, from) {
  let i = from + 1;
  while (i < s.n) {
    const c = s.text[i];
    if (c === "\\") {
      if (s.text[i + 1] === "\n") s.line++;
      i += 2;
      continue;
    }
    if (c === "`") return i + 1;
    if (c === "$" && s.text[i + 1] === "{") {
      i = scanJsBraces(s, i + 2, 1);
      continue;
    }
    if (c === "\n") s.line++;
    i++;
  }
  return s.n;
}

function scanJsBraces(s, from, depth) {
  const b = { sig: "", word: "", depth };
  let i = from;
  while (i < s.n && b.depth > 0) {
    if (s.text[i] === "\n") {
      s.line++;
      i++;
      continue;
    }
    if (isLexSpace(s.text[i])) {
      i++;
      continue;
    }
    i = jsBraceToken(s, b, i);
  }
  return i;
}

function jsBraceToken(s, b, i) {
  const c = s.text[i];
  if (c === "/") return jsBraceSlash(s, b, i);
  if (c === '"' || c === "'") return jsBraceQuote(s, b, i, c);
  if (c === "`") return jsBraceTemplate(s, b, i);
  if (isLexWordChar(c)) return jsBraceWord(s, b, i);
  return jsBracePunct(b, i, c);
}

function jsBraceQuote(s, b, i, quote) {
  const j = scanJsStringBody(s, i, quote);
  b.sig = quote;
  b.word = "";
  return j;
}

function jsBraceTemplate(s, b, i) {
  const j = scanJsTemplateBody(s, i);
  b.sig = "`";
  b.word = "";
  return j;
}

function jsBraceWord(s, b, i) {
  const j = jsWordEnd(s.text, i);
  b.word = s.text.slice(i, j);
  b.sig = "word";
  return j;
}

function jsBracePunct(b, i, c) {
  b.word = "";
  if (c === "{") {
    b.depth++;
    b.sig = "{";
    return i + 1;
  }
  if (c === "}") {
    b.depth--;
    b.sig = "}";
    return i + 1;
  }
  b.sig = c;
  return i + 1;
}

function jsBraceSlash(s, b, i) {
  if (s.text[i + 1] === "/") return pushLineComment(s, i);
  if (s.text[i + 1] === "*") return pushBlockComment(s, i);
  if (regexAllowedAfter(b.sig, b.word, JS_REGEX_KEYWORDS, JS_BLOCKED_TAIL)) return jsBraceRegex(s, b, i);
  b.sig = "/";
  b.word = "";
  return i + 1;
}

function jsBraceRegex(s, b, i) {
  const j = scanJsRegexBody(s, i);
  if (j < 0) {
    b.sig = "/";
    b.word = "";
    return i + 1;
  }
  b.sig = "regex";
  b.word = "";
  return j;
}
