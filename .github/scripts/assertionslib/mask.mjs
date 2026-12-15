import assert from "node:assert/strict";
import { failAt, regexAllowedAfter, scanString, scanRegexBody, skipComment, scanWord, stepRegexState, JS_WORDCHAR, JS_WS, JS_QUOTES } from "./lexcore.mjs";
import { scanTemplate, resetSig } from "./lex.mjs";

function maskSpan(text, out, from, kind) {
  assert(text[from] === kind, `maskSpan masks the span that ${JSON.stringify(kind)} opens at ${from}; the caller passes the character it matched at that offset, and scanning for any other delimiter reads past the span`);
  let end;
  if (kind === '"' || kind === "'") end = scanString(text, from, kind, (why, idx) => failAt(text, why, idx));
  else if (kind === "`") end = scanTemplate(text, from, (why, idx) => failAt(text, why, idx));
  else end = scanRegexBody(text, from);
  if (end < 0) return from + 1;
  assert(end > from && end <= text.length, `the span that opens at ${from} was masked up to ${end}; maskAt resumes there, and an end at or before ${from} leaves the span's body visible to the assertion scan`);
  for (let k = from; k < end; k++) if (out[k] !== "\n") out[k] = " ";
  return end;
}

const maskRange = (out, from, to) => {
  assert(Array.isArray(out) && to <= out.length, `maskRange blanks the cells [${from}..${to}) of the mask array, which holds one cell per character; writing past its end appends cells and the mask stops mirroring the text it was built from`);
  assert(to >= from, `maskRange was asked to blank [${from}..${to}); a range that ends before it begins means the caller's span closed on the wrong offset`);
  for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
};

function maskCommentAt(text, i, state, out) {
  if (text[i] !== "/") return -1;
  if (text[i + 1] !== "/" && text[i + 1] !== "*") return -1;
  const end = skipComment(text, i, (why, idx) => failAt(text, why, idx));
  assert(end > i && end <= text.length, `the comment at ${i} ends at ${end}; maskAt resumes there, so an end at or before ${i} spins the walk on the same two characters`);
  maskRange(out, i, end);
  resetSig(state);
  assert(state.sig === "" && state.word === "", `after the comment at ${i} the signature reads ${JSON.stringify(state.sig)}, or the / of a regex that follows it is judged against the comment's own opener`);
  return end;
}

function maskQuotedAt(text, i, state, out) {
  const c = text[i];
  if (!JS_QUOTES.has(c)) return -1;
  const end = maskSpan(text, out, i, c);
  assert(end > i && end <= text.length, `the ${c} span at ${i} was masked to ${end}; maskAt resumes there, so an end at or before ${i} walks the same quote forever`);
  assert(text[end - 1] === c, `the ${c} span at ${i} closed on ${JSON.stringify(text[end - 1])}; a span that does not end on its own quote stopped somewhere else and its body stays visible to the assertion scan`);
  state.sig = c;
  state.sig2 = "";
  state.word = "";
  return end;
}

function maskRegexAt(text, i, state, out) {
  if (text[i] !== "/") return -1;
  assert(Number.isInteger(i) && i >= 0 && i < text.length, `maskRegexAt tried a regex literal at offset ${i} of the ${text.length}-character text; maskAt walks every step at one offset and reads text[${i}]`);
  assert(typeof state?.sig === "string" && typeof state?.word === "string", `maskRegexAt asks regexAllowedAfter about ${JSON.stringify(state.sig)}, ${JSON.stringify(state.word)} and ${JSON.stringify(state.sig2)}; a state without those fields reads as neither blocked nor doubled and masks a division as a regex`);
  if (!regexAllowedAfter(state.sig, state.word, state.sig2)) return -1;
  const end = scanRegexBody(text, i);
  if (end < 0) return -1;
  maskRange(out, i, end);
  return stepRegexState(text, i, end, state);
}

function maskWordAt(text, i, state) {
  if (!JS_WORDCHAR.test(text[i])) return -1;
  const end = scanWord(text, i, state);
  assert(end > i && end <= text.length, `the word at ${i} ends at ${end}; maskAt resumes there, and an end at or before ${i} re-reads the same character forever`);
  assert(state.word === text.slice(i, end), `scanWord left ${JSON.stringify(state.word)} for the word at ${i}; regexAllowedAfter reads state.word to tell a keyword before / from an operand, so a word that is not the text just consumed misreads the next /`);
  state.sig = "word";
  state.sig2 = "";
  return end;
}

const MASK_STEPS = [maskCommentAt, maskQuotedAt, maskRegexAt, maskWordAt];

function maskAt(text, i, state, out) {
  assert(Number.isInteger(i) && i >= 0 && i < text.length, `maskAt tries every step at one offset and was asked about ${i} in a ${text.length}-character text; each step reads text[${i}]`);
  for (const step of MASK_STEPS) {
    const end = step(text, i, state, out);
    if (end >= 0) {
      assert(end > i && end <= text.length, `the step that matched at ${i} returned ${end}; maskJs assigns that to its cursor, and a return at or before ${i} never leaves the character that started it`);
      return end;
    }
  }
  return -1;
}

export function maskJs(text) {
  assert(typeof text === "string", `maskJs masks a file's text before the block walk and was handed ${typeof text}; readHeadFile returns the text git show wrote`);
  const out = text.split("");
  const state = { sig: "", sig2: "", word: "" };
  let i = 0;
  while (i < text.length) {
    const end = maskAt(text, i, state, out);
    if (end >= 0) {
      i = end;
      continue;
    }
    const c = text[i];
    if (!JS_WS.test(c)) {
      state.sig2 = state.sig;
      state.sig = c;
      state.word = "";
    }
    i++;
  }
  const masked = out.join("");
  assert(masked.length === text.length && masked.split("\n").length === text.split("\n").length, `masking a ${text.length}-character, ${text.split("\n").length}-line text produced ${masked.length} characters over ${masked.split("\n").length} lines; scan.mjs reads block offsets and unparsable lines out of the mask, so a mask that is not the same shape reports the wrong place`);
  return masked;
}
