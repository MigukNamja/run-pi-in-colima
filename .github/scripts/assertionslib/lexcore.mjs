import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export class UnparsableError extends Error {
  constructor(message, line) {
    assert(typeof message === "string" && message !== "", `UnparsableError carries ${JSON.stringify(message)} as its reason; scan.mjs prints it after the file and line a block could not be read, and an empty one names nothing to fix`);
    assert(Number.isInteger(line) && line > 0, `UnparsableError's line is ${line}; failAt derives it from lineOfIdx, which is 1-based, so 0 or a non-integer points the reader at a line that does not exist`);
    super(message);
    this.line = line;
  }
}

export const normText = (s) => {
  assert(typeof s === "string", `normText canonicalises a block's text before it is hashed and was handed ${typeof s}; readHeadFile and the file read both return strings`);
  const out = s.replace(/\s+/g, " ").trim();
  assert(out === out.trim() && !out.includes("\n"), `normalising ${JSON.stringify(s.slice(0, 40))} produced ${JSON.stringify(out)}; the allowlist hash is computed over this canonical one-line form, and a form that kept a newline or an edge space would hash differently for every re-indent of the same block`);
  return out;
};

export const sha256Hex = (s) => {
  assert(typeof s === "string", `sha256Hex hashes the text a gate compares against a pasted hash and was handed ${typeof s}; a Buffer would hash the same bytes but a non-buffer would throw inside the digest`);
  const hex = createHash("sha256").update(s, "utf8").digest("hex");
  assert(/^[0-9a-f]{64}$/.test(hex), `the digest of the text came back as ${JSON.stringify(hex.slice(0, 16))}…; the vetted and allowlist tables hold 64-character lowercase hex, and any other encoding never matches an entry`);
  return hex;
};

const JS_REGEX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
  "throw", "case", "do", "else", "yield", "await",
]);
const JS_BLOCKED_TAIL = /[0)\]'"`}.]/;
const REGEX_BLOCKED_SIGS = new Set(["", "word", "regex", "`", '"', "'"]);

const isDoubledOperator = (prevSig, prevSig2) => {
  assert(typeof prevSig === "string" && typeof prevSig2 === "string", `isDoubledOperator was asked about ${JSON.stringify(prevSig)} after ${JSON.stringify(prevSig2)}; the lexer's signature fields are always strings, an empty one meaning the start of the text, and a non-string reads as neither the same nor different`);
  const doubled = (prevSig === "+" || prevSig === "-") && prevSig2 === prevSig;
  assert(!doubled || prevSig === "+" || prevSig === "-", `regexAllowedAfter refuses a regex after a doubled signature, because after \`i++\` the slash is a division; if \`doubled\` were ever true for ${JSON.stringify(prevSig)}, \`x = a ${prevSig}${prevSig} /re/.test(s)\` would lex that regex as a division and every assertion inside the block would count as code`);
  return doubled;
};

export const regexAllowedAfter = (prevSig, prevWord, prevSig2) => {
  assert(typeof prevSig === "string" && typeof prevWord === "string" && typeof prevSig2 === "string", `regexAllowedAfter was asked about the state ${JSON.stringify(prevSig)} / ${JSON.stringify(prevWord)} / ${JSON.stringify(prevSig2)}; the lexer always carries strings, and a non-string reads as neither a blocked tail nor a keyword`);
  const allowed =
    !REGEX_BLOCKED_SIGS.has(prevSig) &&
    !isDoubledOperator(prevSig, prevSig2) &&
    (JS_REGEX_KEYWORDS.has(prevWord) || !JS_BLOCKED_TAIL.test(prevSig));
  assert(allowed || REGEX_BLOCKED_SIGS.has(prevSig) || isDoubledOperator(prevSig, prevSig2) || JS_BLOCKED_TAIL.test(prevSig), `a / after ${JSON.stringify(prevSig)} ${JSON.stringify(prevWord)} was refused by no rule this function applies; the tables have drifted from the answer`);
  return allowed;
};

/**
 * Same-length mask of everything that is not code: line/block comments
 * (JSDoc included), strings, template literals (with ${} recursion) and
 * regex literals. Masked characters become spaces; newlines survive, so
 * every offset and line number in the masked text is the original's.
 */
export function lineOfIdx(text, idx) {
  assert(typeof text === "string" && Number.isInteger(idx) && idx >= 0, `lineOfIdx counts the newlines before offset ${idx} of a text, which is an index into the same text and never a negative one; a negative index would answer line 1 for an offset no caller holds`);
  let line = 1;
  for (let k = 0; k < idx && k < text.length; k++) if (text[k] === "\n") line++;
  assert(line >= 1 && line <= text.split("\n").length, `offset ${idx} is on line ${line} of a ${text.split("\n").length}-line text; scan.mjs prints that number in its UNPARSABLE verdict and an offset outside the text points at a line that does not exist`);
  return line;
}

export const failAt = (text, why, idx) => {
  assert(typeof why === "string" && why !== "", `failAt is the lexer's only way out of an unterminated span and was given ${JSON.stringify(why)}; the reason reaches the reader as the UNPARSABLE verdict's explanation`);
  assert(Number.isInteger(idx) && idx >= 0 && idx <= text.length, `failAt reports the failure at offset ${idx} of a ${text.length}-character text, and an offset outside it puts the verdict on a line that does not exist`);
  throw new UnparsableError(why, lineOfIdx(text, idx));
};

export function scanString(text, from, quote, fail) {
  assert(quote === '"' || quote === "'", `scanString walks a ${JSON.stringify(quote)}-quoted string; a backtick is a template literal, which scanTemplate walks through its interpolations instead`);
  const n = text.length;
  let k = from + 1;
  while (k < n) {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === quote) {
      assert(k + 1 > from && k + 1 <= n, `the string opened at ${from} closes at ${k + 1}; the caller masks text[${from}..${k + 1}) and resumes there, and an end at or before ${from} leaves the string's body visible to the assertion scan`);
      return k + 1;
    }
    if (text[k] === "\n") fail(`unterminated ${quote === '"' ? "double" : "single"}-quoted string`, k);
    k++;
  }
  fail("unterminated string at end of file", from);
}

export function scanRegexBody(text, from) {
  assert(text.slice(from, from + 1) === "/", `scanRegexBody walks a regex literal's body from its opening slash and was called at offset ${from}, which holds ${JSON.stringify(text.slice(from, from + 1))}`);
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
      assert(j > from, `the regex at ${from} closes at ${j}, past its own body; the caller masks text[${from}..${j}) and resumes there`);
      return j;
    }
    k++;
  }
  return -1;
}

export function stepRegexState(text, i, end, state) {
  assert(end > i && end <= text.length, `the regex at ${i} ends at ${end}, and both the lexer and the mask resume there; an end at or before ${i} rescans the same body`);
  state.sig = "regex";
  state.sig2 = "";
  state.word = "";
  assert(state.word === "" && state.sig === "regex", `after the regex at ${i} the state carries ${JSON.stringify(state.word)}, or the / of the next literal is judged against a word that ended before it`);
  return end;
}

export function skipComment(text, k, fail) {
  assert(text[k] === "/" && (text[k + 1] === "/" || text[k + 1] === "*"), `skipComment starts at the two characters that open a comment and found ${JSON.stringify(text.slice(k, k + 2))} at ${k}; its callers only reach it once they have matched those`);
  if (text[k + 1] === "/") {
    const end = text.indexOf("\n", k) < 0 ? text.length : text.indexOf("\n", k);
    assert(end > k && end <= text.length, `the line comment at ${k} ends at ${end}; the caller masks up to that offset and resumes there, so an end at or before ${k} leaves the comment's own text visible`);
    return end;
  }
  const j = text.indexOf("*/", k + 2);
  if (j < 0) fail("unterminated block comment", k);
  assert(j + 2 > k && j + 2 <= text.length, `the block comment at ${k} closes at ${j + 2}, just past its */; the caller resumes there, and an end inside the comment leaves its text visible to the assertion scan`);
  return j + 2;
}

export function scanWord(text, k, state) {
  assert(typeof text[k] === "string" && JS_WORDCHAR.test(text[k]), `scanWord runs from a word character and was called at ${k}, which holds ${JSON.stringify(text[k])}; the first character it consumes is part of the word`);
  let j = k;
  while (j < text.length && /[A-Za-z0-9_$]/.test(text[j])) j++;
  state.word = text.slice(k, j);
  assert(j > k && j <= text.length, `the word at ${k} runs to ${j}; every caller resumes the walk there, and an end at or before ${k} re-reads the same character forever`);
  return j;
}

export const JS_WORDCHAR = /[A-Za-z0-9_$]/;
export const JS_WS = /\s/;
export const JS_QUOTES = new Set(["`", '"', "'"]);

export function consumeWord(text, k, state) {
  if (!JS_WORDCHAR.test(text[k])) return -1;
  const end = scanWord(text, k, state);
  assert(end > k && end <= text.length, `the word at ${k} ends at ${end}; the walk that consumed it resumes there, and an end at or before ${k} re-reads the same character forever`);
  assert(state.word === text.slice(k, end), `scanWord left ${JSON.stringify(state.word)} for the word at ${k}; regexAllowedAfter reads state.word to tell a keyword before / from an operand, so a word that is not the text just consumed misreads the next /`);
  state.sig = "word";
  state.sig2 = "";
  return end;
}
