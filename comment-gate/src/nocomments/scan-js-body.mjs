/**
 * scan-js-body.mjs — the JS lexer's literal-body scanners: quoted strings,
 * template literals with their ${} interpolation (one flat loop over a stack
 * of frames — the braces walker tracks strings, templates, regexes and words
 * inside an interpolation), and the punctuation handler that decides
 * regex-vs-division inside it.
 */

import assert from "node:assert/strict";
import { isLexSpace, isLexWordChar, pushBlockComment, pushLineComment, regexAllowedAfter } from "./spans.mjs";
import { JS_BLOCKED_TAIL, JS_REGEX_KEYWORDS, jsWordEnd, scanJsRegexBody } from "./scan-js-token.mjs";

export function scanJsStringBody(s, from, quote) {
  assert(s.text[from] === quote, "from points at the opening quote");
  assert(quote === "'" || quote === '"', "quote is a single or double quote");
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
  assert(from >= 0 && from < s.n, `from is ${from}, which is not an index into the ${s.n}-unit scanner text — jsTemplate calls this only where a backtick opens a template`);
  assert(s.text[from] === "`", `s.text[${from}] is ${s.text[from]}, not the backtick that opens the template — jsTemplate walks here only from a backtick`);
  const stack = [];
  let i = from + 1;
  while (i < s.n) {
    const top = stack[stack.length - 1];
    if (top !== undefined && top.kind === "brace") {
      i = jsBraceStep(s, stack, i);
      continue;
    }
    if (s.text[i] === "`") {
      if (stack.length === 0) return i + 1;
      stack.pop();
      const under = stack[stack.length - 1];
      if (under !== undefined) {
        under.sig = "`";
        under.word = "";
      }
      i++;
      continue;
    }
    i = jsTemplateStep(s, stack, i);
  }
  return s.n;
}

function jsTemplateStep(s, stack, i) {
  assert(i >= 0 && i < s.n, `i is ${i}, which is not an index into the ${s.n}-unit scanner text — scanJsTemplateBody walks this text and stops at its end`);
  assert(s.text[i] !== "`", `i is ${i}, on the backtick that closes the template, where s.text[${i}] is ${s.text[i]} — scanJsTemplateBody returns at a closing backtick before it steps`);
  const c = s.text[i];
  if (c === "\\") {
    if (s.text[i + 1] === "\n") s.line++;
    return i + 2;
  }
  if (c === "$" && s.text[i + 1] === "{") {
    stack.push({ kind: "brace", sig: "", word: "", depth: 1 });
    return i + 2;
  }
  if (c === "\n") s.line++;
  return i + 1;
}

function jsBraceStep(s, stack, i) {
  assert(i >= 0 && i < s.n, `i is ${i}, which is not an index into the ${s.n}-unit scanner text — scanJsTemplateBody walks this text and stops at its end`);
  assert(stack.length > 0, `stack.length is ${stack.length}, so no frame is open to close — the walker closed a frame its opener never pushed`);
  const c = s.text[i];
  if (c === "\n") {
    s.line++;
    return i + 1;
  }
  if (isLexSpace(c)) return i + 1;
  return jsBraceToken(s, stack, i);
}

function jsBraceToken(s, stack, i) {
  assert(i >= 0 && i < s.n, `i is ${i}, which is not an index into the ${s.n}-unit scanner text — jsBraceStep dispatches it inside the text it walks`);
  assert(stack.length > 0, `stack.length is ${stack.length}, so no frame is open to close — the walker closed a frame its opener never pushed`);
  const c = s.text[i];
  if (c === "/") return jsBraceSlash(s, stack, i);
  if (c === '"' || c === "'") return jsBraceQuote(s, stack, i, c);
  if (c === "`") return jsBraceTemplate(s, stack, i);
  if (isLexWordChar(c)) return jsBraceWord(s, stack, i);
  return jsBracePunct(s, stack, i, c);
}

function jsBraceQuote(s, stack, i, quote) {
  assert(quote === "'" || quote === '"', `the quote character is ${JSON.stringify(quote)}, which opens no string — jsBraceToken dispatches a quote character only where one opens a string`);
  assert(stack.length > 0, `stack.length is ${stack.length}, so no frame is open to close — the walker closed a frame its opener never pushed`);
  const j = scanJsStringBody(s, i, quote);
  const b = stack[stack.length - 1];
  b.sig = quote;
  b.word = "";
  return j;
}

function jsBraceTemplate(s, stack, i) {
  assert(s.text[i] === "`", `s.text[${i}] is ${JSON.stringify(s.text[i])}, which is no backtick, so no nested template opens at ${i} — jsBraceToken routes a backtick here and nowhere else`);
  assert(stack.length > 0, `stack.length is ${stack.length}, so no frame is open to close — the walker closed a frame its opener never pushed`);
  stack.push({ kind: "template", sig: "", word: "", depth: 0 });
  return i + 1;
}

function jsBraceWord(s, stack, i) {
  assert(isLexWordChar(s.text[i]), `s.text[${i}] is ${JSON.stringify(s.text[i])}, which is no word character — jsBraceToken dispatches a word only on one`);
  assert(stack.length > 0, `stack.length is ${stack.length}, so no frame is open to close — the walker closed a frame its opener never pushed`);
  const b = stack[stack.length - 1];
  const j = jsWordEnd(s.text, i);
  b.word = s.text.slice(i, j);
  b.sig = "word";
  return j;
}

function jsBracePunct(s, stack, i, c) {
  assert(s.text[i] === c, `s.text[${i}] is ${JSON.stringify(s.text[i])}, not the ${JSON.stringify(c)} that routes a character to jsBracePunct — jsBraceToken dispatches on the character it reads`);
  assert(stack.length > 0, `stack.length is ${stack.length}, so no frame is open to close — the walker closed a frame its opener never pushed`);
  const b = stack[stack.length - 1];
  b.word = "";
  if (c === "{") {
    b.depth++;
    b.sig = "{";
    return i + 1;
  }
  if (c === "}") {
    b.depth--;
    b.sig = "}";
    if (b.depth === 0) stack.pop();
    return i + 1;
  }
  b.sig = c;
  return i + 1;
}

function jsBraceSlash(s, stack, i) {
  assert(s.text[i] === "/", `s.text[${i}] is ${JSON.stringify(s.text[i])}, not a slash — jsBraceToken dispatches one only where a comment, a division or a regex opens`);
  assert(stack.length > 0, `stack.length is ${stack.length}, so no frame is open to close — the walker closed a frame its opener never pushed`);
  const b = stack[stack.length - 1];
  if (s.text[i + 1] === "/") return pushLineComment(s, i);
  if (s.text[i + 1] === "*") return pushBlockComment(s, i);
  if (regexAllowedAfter(b.sig, b.word, JS_REGEX_KEYWORDS, JS_BLOCKED_TAIL)) return jsBraceRegex(s, stack, i);
  b.sig = "/";
  b.word = "";
  return i + 1;
}

function jsBraceRegex(s, stack, i) {
  assert(s.text[i] === "/", `s.text[${i}] is ${JSON.stringify(s.text[i])}, not a slash — jsBraceSlash dispatches one only where a regex opens`);
  assert(stack.length > 0, `stack.length is ${stack.length}, so no frame is open to close — the walker closed a frame its opener never pushed`);
  const b = stack[stack.length - 1];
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