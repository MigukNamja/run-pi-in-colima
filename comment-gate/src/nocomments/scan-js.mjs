/**
 * scan-js.mjs — the JavaScript/TypeScript lexer: strings, template literals
 * (with ${} recursion), and regex literals (previous-significant-token
 * heuristic) are tracked; `/**` opens a kept doc block, any other `/*` a
 * finding, `//` a finding, a line-1 `#!` a shebang. The literal-body
 * scanners live in scan-js-body.mjs, the token-level leaf (regex data, word
 * end) in scan-js-token.mjs. Detection rules are pinned differentially
 * against `node --check` in comment-gate/test/nocomments.test.mjs.
 */

import { isLexWordChar, pushBlockComment, pushLineComment, regexAllowedAfter, tokenScan } from "./spans.mjs";
import { JS_BLOCKED_TAIL, JS_REGEX_KEYWORDS, jsWordEnd, scanJsRegexBody } from "./scan-js-token.mjs";
import { scanJsStringBody, scanJsTemplateBody } from "./scan-js-body.mjs";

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
