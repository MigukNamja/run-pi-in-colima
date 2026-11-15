import { failAt, regexAllowedAfter, scanString, scanRegexBody, skipComment, scanWord, JS_WORDCHAR, JS_QUOTES } from "./lexcore.mjs";

export const resetSig = (state) => {
  state.sig = "";
  state.sig2 = "";
  state.word = "";
};

export function scanTemplate(text, from, fail) {
  const n = text.length;
  let k = from + 1;
  while (k < n) {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === "`") return k + 1;
    if (text[k] === "$" && text[k + 1] === "{") {
      k = scanBraces(text, k + 2, fail);
      continue;
    }
    k++;
  }
  fail("unterminated template literal at end of file", from);
}

function scanBraces(text, from, fail) {
  const state = { sig: "", sig2: "", word: "", depth: 1 };
  let k = from;
  while (k < text.length && state.depth > 0) k = stepLexer(text, k, state, fail);
  if (state.depth > 0) fail("unterminated ${…} interpolation at end of file", from);
  return k;
}

function lexComment(text, k, state, fail) {
  if (text[k] !== "/") return -1;
  if (text[k + 1] !== "/" && text[k + 1] !== "*") return -1;
  const end = skipComment(text, k, fail);
  resetSig(state);
  return end;
}

function lexQuoted(text, k, state, fail) {
  const c = text[k];
  if (!JS_QUOTES.has(c)) return -1;
  const end = c === "`" ? scanTemplate(text, k, fail) : scanString(text, k, c, fail);
  state.sig = c;
  state.sig2 = "";
  state.word = "";
  return end;
}

function lexRegex(text, k, state) {
  if (text[k] !== "/") return -1;
  const end = tryRegex(text, k, state);
  if (end < 0) return -1;
  state.sig = "regex";
  state.sig2 = "";
  state.word = "";
  return end;
}

function tryRegex(text, k, state) {
  if (!regexAllowedAfter(state.sig, state.word, state.sig2)) return -1;
  return scanRegexBody(text, k);
}

function lexWord(text, k, state) {
  if (!JS_WORDCHAR.test(text[k])) return -1;
  const end = scanWord(text, k, state);
  state.sig = "word";
  state.sig2 = "";
  return end;
}

function lexBrace(text, k, state) {
  const c = text[k];
  if (c !== "{" && c !== "}") return -1;
  state.depth += c === "{" ? 1 : -1;
  state.sig = c;
  state.sig2 = "";
  state.word = "";
  return k + 1;
}

const LEX_STEPS = [lexComment, lexQuoted, lexRegex, lexWord, lexBrace];

function stepLexer(text, k, state, fail) {
  for (const step of LEX_STEPS) {
    const end = step(text, k, state, fail);
    if (end >= 0) return end;
  }
  const c = text[k];
  if (!/\s/.test(c)) {
    state.sig2 = state.sig;
    state.sig = c;
    state.word = "";
  }
  return k + 1;
}
