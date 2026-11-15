import { failAt, regexAllowedAfter, scanString, scanRegexBody, skipComment, scanWord, JS_WORDCHAR, JS_WS, JS_QUOTES } from "./lexcore.mjs";
import { scanTemplate, resetSig } from "./lex.mjs";

function maskSpan(text, out, from, kind) {
  const fail = (why, idx) => failAt(text, why, idx);
  let end;
  if (kind === '"' || kind === "'") end = scanString(text, from, kind, fail);
  else if (kind === "`") end = scanTemplate(text, from, fail);
  else end = scanRegexBody(text, from);
  if (end < 0) return from + 1;
  for (let k = from; k < end; k++) if (out[k] !== "\n") out[k] = " ";
  return end;
}

const maskRange = (out, from, to) => {
  for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
};

const maskFailer = (text) => (why, idx) => failAt(text, why, idx);

function maskCommentAt(text, i, state, out) {
  if (text[i] !== "/") return -1;
  if (text[i + 1] !== "/" && text[i + 1] !== "*") return -1;
  const end = skipComment(text, i, maskFailer(text));
  maskRange(out, i, end);
  resetSig(state);
  return end;
}

function maskQuotedAt(text, i, state, out) {
  const c = text[i];
  if (!JS_QUOTES.has(c)) return -1;
  const end = maskSpan(text, out, i, c);
  state.sig = c;
  state.sig2 = "";
  state.word = "";
  return end;
}

function maskRegexAt(text, i, state, out) {
  if (text[i] !== "/") return -1;
  if (!regexAllowedAfter(state.sig, state.word, state.sig2)) return -1;
  const end = scanRegexBody(text, i);
  if (end < 0) return -1;
  maskRange(out, i, end);
  state.sig = "regex";
  state.sig2 = "";
  state.word = "";
  return end;
}

function maskWordAt(text, i, state) {
  if (!JS_WORDCHAR.test(text[i])) return -1;
  const end = scanWord(text, i, state);
  state.sig = "word";
  state.sig2 = "";
  return end;
}

const MASK_STEPS = [maskCommentAt, maskQuotedAt, maskRegexAt, maskWordAt];

function maskAt(text, i, state, out) {
  for (const step of MASK_STEPS) {
    const end = step(text, i, state, out);
    if (end >= 0) return end;
  }
  return -1;
}

export function maskJs(text) {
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
  return out.join("");
}
