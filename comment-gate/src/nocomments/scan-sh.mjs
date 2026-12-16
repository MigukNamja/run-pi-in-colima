import assert from "node:assert/strict";
import { pushLineComment, pushShebang } from "./spans.mjs";
import { isShMetachar, isShSpace, isShSpecial } from "./scan-sh-chars.mjs";
import { armShHeredoc, armShHeredocToken, isShHeredocStart, shHeredocLine } from "./scan-sh-heredoc.mjs";
import { shAnsiStep, shArithStep, shBacktickOpen, shBacktickStep, shDollar, shDoubleQuote, shDqStep, shParamStep } from "./scan-sh-contexts.mjs";

const SH_CONTEXTS = {
  code: shCodeStep,
  dq: shDqStep,
  ansi: shAnsiStep,
  backtick: shBacktickStep,
  param: shParamStep,
  arith: shArithStep,
};

export function scanSh(text) {
  assert(typeof text === "string", `scanSh reads ${typeof text}, not the file text — the registry hands it the content it read off the entry`);
  const s = {
    text,
    n: text.length,
    line: 1,
    spans: [],
    stack: [{ type: "code", atWordStart: true, paren: 0, test: false }],
    heredocQueue: [],
    heredocActive: null,
  };
  let i = text.startsWith("#!") ? pushShebang(s, 0) : 0;
  while (i < s.n) {
    if (s.heredocActive) {
      i = shHeredocLine(s, i);
      continue;
    }
    const fr = s.stack[s.stack.length - 1];
    i = SH_CONTEXTS[fr.type](s, fr, i);
  }
  assert(s.spans.every((sp) => sp.start >= 0 && sp.end >= sp.start), `a shell span runs backwards — the context walk built it from an offset past the end of the text it scanned`);
  return s.spans;
}

function shCodeStep(s, fr, i) {
  assert(s.stack[s.stack.length - 1] === fr, `the code step ran for frame ${JSON.stringify(fr.type)}, which is no longer the top of the stack — scanSh dispatches the top frame's step with the frame it read`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the code step read at offset ${i} of the ${s.n}-unit text — the context walk steps it inside the text`);
  const c = s.text[i];
  if (c === "\n") return shCodeNewline(s, fr, i);
  if (isShSpace(c)) {
    fr.atWordStart = true;
    return i + 1;
  }
  const bracket = shTestBracket(s, fr, i);
  if (bracket !== null) return bracket;
  if (isShSpecial(c)) return shSpecial(s, fr, i);
  fr.atWordStart = false;
  return i + 1;
}

function shTestBracket(s, fr, i) {
  assert(typeof fr.test === "boolean", `the frame carried ${JSON.stringify(fr.test)} for its test flag, not a boolean — shHash reads it to decide whether a "#" can start a comment, and an unset flag would read as "not a test"`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the bracket was tested at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  const two = s.text.slice(i, i + 2);
  if (two === "[[") {
    fr.test = true;
    fr.atWordStart = false;
    return i + 2;
  }
  if (two === "]]" && fr.test) {
    fr.test = false;
    fr.atWordStart = true;
    return i + 2;
  }
  return null;
}

function shCodeNewline(s, fr, i) {
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the newline was stepped at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  assert(s.text[i] === "\n", `the newline handler read ${JSON.stringify(s.text[i])}, not a newline — shCodeStep routes a newline here only at the character that ends a shell line`);
  s.line++;
  fr.atWordStart = true;
  armShHeredoc(s);
  return i + 1;
}

function shSpecial(s, fr, i) {
  assert(isShSpecial(s.text[i]), `shSpecial was dispatched at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a special character — shCodeStep routes only isShSpecial characters here`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the special was read at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  const c = s.text[i];
  if (c === "<") return shLessThan(s, fr, i);
  if (c === "#") return shHash(s, fr, i);
  if (c === "'") return shSingleQuote(s, fr, i);
  if (c === '"') return shDoubleQuote(s, fr, i);
  if (c === "$") return shDollar(s, fr, i);
  if (c === "\\") return shBackslash(s, fr, i);
  if (c === "`") return shBacktickOpen(s, fr, i);
  return shMetachar(s, fr, i);
}

function shLessThan(s, fr, i) {
  assert(s.text[i] === "<", `shLessThan was dispatched at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a "<" — shSpecial routes a "<" here only at the character that opens a redirect or a heredoc`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the "<" was read at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  if (isShHeredocStart(s, fr, i)) return armShHeredocToken(s, fr, i);
  return shMetachar(s, fr, i);
}

function shHash(s, fr, i) {
  assert(s.text[i] === "#", `shHash was dispatched at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a "#" — shSpecial routes a hash here only at the character`);
  assert(typeof fr.atWordStart === "boolean", `the comment gate carries atWordStart ${JSON.stringify(fr.atWordStart)}, not a flag — a "#" is a comment only where the shell would read a word start`);
  if (fr.atWordStart && !shHashMidTest(s, fr, i)) return pushLineComment(s, i);
  fr.atWordStart = false;
  return i + 1;
}

function shHashMidTest(s, fr, i) {
  assert(typeof fr.test === "boolean", `the hash read ${JSON.stringify(fr.test)} for the frame's test flag, not a boolean — a "#" inside a [[ test is judged by the character before it, and that judgement needs the flag`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the hash was tested at offset ${i} of the ${s.n}-unit text — shHash routes the character it dispatched here`);
  if (!fr.test) return false;
  const before = i > 0 ? s.text[i - 1] : "";
  return !isShSpace(before) && before !== "\n";
}

function shSingleQuote(s, fr, i) {
  assert(s.text[i] === "'", `the single-quoted body was scanned from offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the "'" that opens the string — shSpecial routes a quote here only at the opener`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the string was opened at offset ${i} of the ${s.n}-unit text — the body walk steps it inside the text`);
  let j = i + 1;
  while (j < s.n && s.text[j] !== "'") {
    if (s.text[j] === "\n") s.line++;
    j++;
  }
  fr.atWordStart = false;
  return j < s.n ? j + 1 : s.n;
}

function shBackslash(s, fr, i) {
  assert(s.text[i] === "\\", `shBackslash was dispatched at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a backslash — shSpecial routes an escape here only at the character`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the escape was read at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  if (s.text[i + 1] === "\n") s.line++;
  fr.atWordStart = false;
  return i + 2;
}

function shMetachar(s, fr, i) {
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the metacharacter was read at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  assert(typeof fr.paren === "number" && fr.paren >= 0, `the frame carried a paren depth of ${JSON.stringify(fr.paren)} — shMetachar counts the open parens the frame tracks`);
  const c = s.text[i];
  if (c === "(" && s.text[i + 1] === "(") {
    s.stack.push({ type: "arith", depth: 2 });
    return i + 2;
  }
  if (c === "(") fr.paren++;
  if (c === ")") return shCloseParen(s, fr, i);
  fr.atWordStart = true;
  return i + 1;
}

function shCloseParen(s, fr, i) {
  assert(s.text[i] === ")", `shCloseParen was dispatched at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a ")" — shMetachar routes a ")" here only at the character that closes a group`);
  assert(typeof fr.paren === "number" && fr.paren >= 0, `the frame carried a paren depth of ${JSON.stringify(fr.paren)} — the step lowers it and never below zero`);
  fr.paren = Math.max(0, fr.paren - 1);
  if (fr.subshell && fr.paren === 0 && s.stack.length > 1) s.stack.pop();
  fr.atWordStart = true;
  return i + 1;
}
