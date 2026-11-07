/**
 * scan-js.mjs — the JavaScript/TypeScript lexer: strings, template literals
 * (with ${} recursion), and regex literals (previous-significant-token
 * heuristic) are tracked; `/**` opens a kept doc block, any other `/*` a
 * finding, `//` a finding, a line-1 `#!` a shebang. Detection rules are
 * pinned differentially against `node --check` in comment-gate/test/nocomments.test.mjs.
 */

import { isLexSpace, isLexWordChar, pushBlockComment, pushLineComment, pushShebang, regexAllowedAfter, tokenScan } from "./spans.mjs";

const JS_REGEX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
  "throw", "case", "do", "else", "yield", "await",
]);

const JS_BLOCKED_TAIL = /[0-9)\]'"`}.]/;

export function scanJs(text) {
  return tokenScan(text, {}, jsToken);
}

function jsToken(s, i) {
  const c = s.text[i];
  if (c === "/") return jsSlash(s, i);
  if (c === '"' || c === "'") return jsQuoted(s, i, c);
  if (c === "`") return jsTemplate(s, i);
  if (isLexWordChar(c)) return jsWord(s, i);
  s.prevWord = "";
  s.prevSig = c;
  return i + 1;
}

function jsSlash(s, i) {
  const next = s.text[i + 1];
  if (next === "/") return pushLineComment(s, i);
  if (next === "*") return pushBlockComment(s, i);
  if (regexAllowedAfter(s.prevSig, s.prevWord, JS_REGEX_KEYWORDS, JS_BLOCKED_TAIL)) return jsRegex(s, i);
  s.prevWord = "";
  s.prevSig = "/";
  return i + 1;
}

function jsRegex(s, i) {
  const j = scanJsRegexBody(s, i);
  if (j < 0) {
    s.prevSig = "/";
    s.prevWord = "";
    return i + 1;
  }
  s.prevSig = "regex";
  s.prevWord = "";
  return j;
}

function jsQuoted(s, i, quote) {
  const j = scanJsStringBody(s, i, quote);
  s.prevSig = quote;
  s.prevWord = "";
  return j;
}

function jsTemplate(s, i) {
  const j = scanJsTemplateBody(s, i);
  s.prevSig = "`";
  s.prevWord = "";
  return j;
}

function jsWord(s, i) {
  const j = jsWordEnd(s.text, i);
  s.prevWord = s.text.slice(i, j);
  s.prevSig = "word";
  return j;
}

function jsWordEnd(text, i) {
  let j = i;
  while (j < text.length && isLexWordChar(text[j])) j++;
  return j;
}

function scanJsStringBody(s, from, quote) {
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

function scanJsTemplateBody(s, from) {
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

function scanJsRegexBody(s, from) {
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
