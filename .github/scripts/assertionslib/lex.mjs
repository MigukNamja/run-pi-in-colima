import assert from "node:assert/strict";
import { failAt, regexAllowedAfter, scanString, scanRegexBody, skipComment, scanWord, JS_WORDCHAR, JS_QUOTES } from "./lexcore.mjs";

export const resetSig = (state) => {
  assert(typeof state?.sig === "string" && typeof state?.word === "string", `resetSig clears ${JSON.stringify(state)}, whose sig and word fields are what regexAllowedAfter reads to decide whether a / opens a regex`);
  state.sig = "";
  state.sig2 = "";
  state.word = "";
  assert(state.sig === "" && state.sig2 === "" && state.word === "", `a consumed comment or quoted span leaves the signature empty, or the / that follows it is judged against the token that closed it`);
};

export function scanTemplate(text, from, fail) {
  const n = text.length;
  let k = from + 1;
  while (k < n) {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === "`") {
      assert(k + 1 > from && k + 1 <= n, `the template that opens at ${from} closes at ${k + 1}; maskSpan blanks text[${from}..${k + 1}) and an end at or before ${from} leaves the template's body visible to the assertion scan`);
      return k + 1;
    }
    if (text[k] === "$" && text[k + 1] === "{") {
      const next = scanBraces(text, k + 2, fail);
      assert(next > k, `the interpolation opened at ${k + 2} closes at ${next}, past its own $, or this loop re-enters the same braces without advancing`);
      k = next;
      continue;
    }
    k++;
  }
  fail("unterminated template literal at end of file", from);
}

function scanBraces(text, from, fail) {
  assert(text[from - 2] === "$" && text[from - 1] === "{", `scanBraces walks the body of an interpolation and was opened at ${from}, whose two preceding characters are ${JSON.stringify(text.slice(Math.max(0, from - 2), from))} rather than the $ and { only scanTemplate passes`);
  const state = { sig: "", sig2: "", word: "", depth: 1 };
  let k = from;
  while (k < text.length && state.depth > 0) k = stepLexer(text, k, state, fail);
  if (state.depth > 0) fail("unterminated ${…} interpolation at end of file", from);
  assert(k > from && k <= text.length, `the interpolation opened at ${from} closes at ${k}; scanTemplate resumes there, and an end at or before ${from} re-enters the same braces without advancing`);
  return k;
}

function lexComment(text, k, state, fail) {
  if (text[k] !== "/") return -1;
  if (text[k + 1] !== "/" && text[k + 1] !== "*") return -1;
  const end = skipComment(text, k, fail);
  assert(end > k && end <= text.length, `the comment at ${k} ends at ${end}; stepLexer resumes there, so an end at or before ${k} spins the brace walk on the same two characters`);
  resetSig(state);
  assert(state.sig === "" && state.word === "", `after the comment at ${k} the signature reads ${JSON.stringify(state.sig)}, or the / of a regex that follows it is judged against the comment's own opener`);
  return end;
}

function lexQuoted(text, k, state, fail) {
  const c = text[k];
  if (!JS_QUOTES.has(c)) return -1;
  const end = c === "`" ? scanTemplate(text, k, fail) : scanString(text, k, c, fail);
  assert(end > k && end <= text.length, `the ${c} span at ${k} closes at ${end}; stepLexer resumes there, so an end at or before ${k} walks the same quote forever`);
  assert(text[end - 1] === c, `the ${c} span at ${k} closed on ${JSON.stringify(text[end - 1])}; a span that does not end on its own quote stopped somewhere else and its body would be lexed as code`);
  state.sig = c;
  state.sig2 = "";
  state.word = "";
  return end;
}

function lexRegex(text, k, state) {
  if (text[k] !== "/") return -1;
  const end = tryRegex(text, k, state);
  if (end < 0) return -1;
  assert(end > k && end <= text.length, `the regex at ${k} ends at ${end}; stepLexer resumes there, so an end at or before ${k} scans the same body again`);
  state.sig = "regex";
  state.sig2 = "";
  state.word = "";
  assert(state.word === "" && state.sig === "regex", `after the regex at ${k} the state carries ${JSON.stringify(state.word)}, or the / of the next literal is judged against a word that ended before it`);
  return end;
}

function tryRegex(text, k, state) {
  assert(typeof state?.sig === "string" && typeof state?.word === "string", `tryRegex asks regexAllowedAfter about ${JSON.stringify(state.sig)}, ${JSON.stringify(state.word)} and ${JSON.stringify(state.sig2)}; a state without those fields reads as neither blocked nor doubled and turns a division into a regex`);
  const end = scanRegexBody(text, k);
  assert(end === -1 || (end > k && end <= text.length), `the candidate regex at ${k} scanned to ${end}; lexRegex takes that as its new position, and an offset past the text runs the walk off the end`);
  return end;
}

function lexWord(text, k, state) {
  if (!JS_WORDCHAR.test(text[k])) return -1;
  const end = scanWord(text, k, state);
  assert(end > k && end <= text.length, `the word at ${k} ends at ${end}; stepLexer resumes there, and an end at or before ${k} re-reads the same character forever`);
  assert(state.word === text.slice(k, end), `scanWord left ${JSON.stringify(state.word)} for the word at ${k}; regexAllowedAfter reads state.word to tell a keyword before / from an operand, so a word that is not the text just consumed misreads the next /`);
  state.sig = "word";
  state.sig2 = "";
  return end;
}

function lexBrace(text, k, state) {
  const c = text[k];
  if (c !== "{" && c !== "}") return -1;
  assert(Number.isInteger(state.depth) && state.depth >= 1, `lexBrace moved the interpolation depth from ${state.depth} at offset ${k}; scanBraces steps only while the depth is positive, so a depth below 1 here means that guard has stopped holding`);
  state.depth += c === "{" ? 1 : -1;
  assert(state.depth >= 0, `the brace at ${k} took the interpolation walk from ${state.depth - (c === "{" ? 1 : -1)} to ${state.depth}; the walk steps only while the depth is positive, so a negative depth means it closed on a } that belongs to the file around the template`);
  state.sig = c;
  state.sig2 = "";
  state.word = "";
  return k + 1;
}

const LEX_STEPS = [lexComment, lexQuoted, lexRegex, lexWord, lexBrace];

function stepLexer(text, k, state, fail) {
  assert(Number.isInteger(k) && k >= 0 && k < text.length, `stepLexer advances the brace walk one offset at a time and was asked about ${k} in a ${text.length}-character text; every step reads text[${k}]`);
  for (const step of LEX_STEPS) {
    const end = step(text, k, state, fail);
    if (end >= 0) {
      assert(end > k && end <= text.length, `the step that matched at ${k} returned ${end}; scanBraces assigns that to its cursor, and a return at or before ${k} never leaves the character that started it`);
      return end;
    }
  }
  const c = text[k];
  if (!/\s/.test(c)) {
    state.sig2 = state.sig;
    state.sig = c;
    state.word = "";
  }
  return k + 1;
}
