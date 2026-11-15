/**
 * scan-sh.mjs — the POSIX/bash lexer: a stack of contexts (code, dq, ansi,
 * backtick, param, arith) with a heredoc line-queue, tracking word starts so
 * `#` lands as a comment only where the shell would read it as one. The
 * pushed-frame contexts and their openers live in scan-sh-contexts.mjs, the
 * heredoc queue in scan-sh-heredoc.mjs, the shared character classes in
 * scan-sh-chars.mjs. Detection rules are pinned differentially against
 * `bash -n` in comment-gate/test/nocomments.test.mjs.
 */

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
  const s = {
    text,
    n: text.length,
    line: 1,
    spans: [],
    stack: [{ type: "code", atWordStart: true, paren: 0 }],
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
  return s.spans;
}

function shCodeStep(s, fr, i) {
  const c = s.text[i];
  if (c === "\n") return shCodeNewline(s, fr, i);
  if (isShSpace(c)) {
    fr.atWordStart = true;
    return i + 1;
  }
  if (isShSpecial(c)) return shSpecial(s, fr, i);
  fr.atWordStart = false;
  return i + 1;
}

function shCodeNewline(s, fr, i) {
  s.line++;
  fr.atWordStart = true;
  armShHeredoc(s);
  return i + 1;
}

function shSpecial(s, fr, i) {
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
  if (isShHeredocStart(s, fr, i)) return armShHeredocToken(s, fr, i);
  return shMetachar(s, fr, i);
}

function shHash(s, fr, i) {
  if (fr.atWordStart) return pushLineComment(s, i);
  fr.atWordStart = false;
  return i + 1;
}

function shSingleQuote(s, fr, i) {
  let j = i + 1;
  while (j < s.n && s.text[j] !== "'") {
    if (s.text[j] === "\n") s.line++;
    j++;
  }
  fr.atWordStart = false;
  return j < s.n ? j + 1 : s.n;
}

function shBackslash(s, fr, i) {
  if (s.text[i + 1] === "\n") s.line++;
  fr.atWordStart = false;
  return i + 2;
}

function shMetachar(s, fr, i) {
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
  fr.paren = Math.max(0, fr.paren - 1);
  if (fr.subshell && fr.paren === 0 && s.stack.length > 1) s.stack.pop();
  fr.atWordStart = true;
  return i + 1;
}
