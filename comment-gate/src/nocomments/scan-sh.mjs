/**
 * scan-sh.mjs — the POSIX/bash lexer: a stack of contexts (code, dq, ansi,
 * backtick, param, arith) with a heredoc line-queue, tracking word starts so
 * `#` lands as a comment only where the shell would read it as one. Detection
 * rules are pinned differentially against `bash -n` in
 * comment-gate/test/nocomments.test.mjs.
 */

import { pushLineComment, pushShebang } from "./spans.mjs";

function isShSpace(c) {
  return c === " " || c === "\t" || c === "\r";
}

function isShMetachar(c) {
  return "|&;()<>".includes(c);
}

function isShSpecial(c) {
  return isShMetachar(c) || "#\\'\"$`".includes(c);
}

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

function armShHeredoc(s) {
  if (s.heredocQueue.length > 0 && !s.heredocActive) s.heredocActive = s.heredocQueue[0];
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

function isShHeredocStart(s, fr, i) {
  if (s.text[i + 1] !== "<") return false;
  if (s.text[i + 2] === "<") return false;
  if (s.text[i - 1] === "<") return false;
  return fr.paren === 0 || fr.fromDollar;
}

function armShHeredocToken(s, fr, i) {
  const h = readShHeredocDelim(s, i);
  if (h.delim) s.heredocQueue.push(h);
  fr.atWordStart = false;
  return Math.max(h.end, i + 2);
}

function readShHeredocDelim(s, i) {
  let j = i + 2;
  let tabbed = false;
  if (s.text[j] === "-") {
    tabbed = true;
    j++;
  }
  while (j < s.n && isShSpace(s.text[j])) j++;
  if (s.text[j] === "'" || s.text[j] === '"') return shQuotedDelim(s, j, tabbed);
  return shBareDelim(s, j, tabbed);
}

function shQuotedDelim(s, j, tabbed) {
  const q = s.text[j];
  j++;
  let delim = "";
  while (j < s.n && s.text[j] !== q) {
    delim += s.text[j];
    j++;
  }
  return { delim, tabbed, end: j + 1 };
}

function shBareDelim(s, j, tabbed) {
  let delim = "";
  while (j < s.n && !/[\s|&;()<>\n]/.test(s.text[j])) {
    delim += s.text[j];
    j++;
  }
  return { delim, tabbed, end: j };
}

function shHeredocLine(s, i) {
  let j = s.text.indexOf("\n", i);
  const last = j < 0;
  if (last) j = s.n;
  const wasDelim = shHeredocIsDelim(s, s.text.slice(i, j));
  const next = last ? s.n : j + 1;
  if (!last) s.line++;
  if (wasDelim) shHeredocAdvance(s);
  return next;
}

function shHeredocIsDelim(s, content) {
  const stripped = s.heredocActive.tabbed ? content.replace(/^\t+/, "") : content;
  return stripped === s.heredocActive.delim;
}

function shHeredocAdvance(s) {
  s.heredocQueue.shift();
  s.heredocActive = s.heredocQueue[0] || null;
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

function shDoubleQuote(s, fr, i) {
  s.stack.push({ type: "dq" });
  fr.atWordStart = false;
  return i + 1;
}

function shDollar(s, fr, i) {
  const t = s.text;
  if (t[i + 1] === "'") {
    shPush(s, fr, { type: "ansi" });
    return i + 2;
  }
  if (t[i + 1] === '"') {
    shPush(s, fr, { type: "dq" });
    return i + 2;
  }
  if (t[i + 1] === "(" && t[i + 2] === "(") {
    shPush(s, fr, { type: "arith", depth: 2 });
    return i + 3;
  }
  if (t[i + 1] === "(") {
    shPush(s, fr, { type: "code", atWordStart: true, paren: 1, fromDollar: true, subshell: true });
    return i + 2;
  }
  if (t[i + 1] === "{") {
    shPush(s, fr, { type: "param", depth: 1 });
    return i + 2;
  }
  fr.atWordStart = false;
  return i + 1;
}

function shPush(s, fr, frame) {
  s.stack.push(frame);
  fr.atWordStart = false;
}

function shBackslash(s, fr, i) {
  if (s.text[i + 1] === "\n") s.line++;
  fr.atWordStart = false;
  return i + 2;
}

function shBacktickOpen(s, fr, i) {
  s.stack.push({ type: "backtick", atWordStart: true });
  fr.atWordStart = false;
  return i + 1;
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

function shDqStep(s, fr, i) {
  const c = s.text[i];
  if (c === "\\") return shDqBackslash(s, i);
  if (c === '"') {
    s.stack.pop();
    return i + 1;
  }
  if (c === "$") return shDqDollar(s, i);
  if (c === "`") {
    s.stack.push({ type: "backtick", atWordStart: true });
    return i + 1;
  }
  if (c === "\n") s.line++;
  return i + 1;
}

function shDqBackslash(s, i) {
  if (s.text[i + 1] === "\n") s.line++;
  return i + 2;
}

function shDqDollar(s, i) {
  if (s.text[i + 1] === "(") {
    s.stack.push({ type: "code", atWordStart: true, paren: 1, subshell: true });
    return i + 2;
  }
  if (s.text[i + 1] === "{") {
    s.stack.push({ type: "param", depth: 1 });
    return i + 2;
  }
  return i + 1;
}

function shAnsiStep(s, fr, i) {
  const c = s.text[i];
  if (c === "\\") return shDqBackslash(s, i);
  if (c === "'") {
    s.stack.pop();
    return i + 1;
  }
  if (c === "\n") s.line++;
  return i + 1;
}

function shBacktickStep(s, fr, i) {
  const c = s.text[i];
  if (c === "\\") return i + 2;
  if (c === "`") {
    s.stack.pop();
    return i + 1;
  }
  if (c === "\n") {
    s.line++;
    fr.atWordStart = true;
    return i + 1;
  }
  if (isShSpace(c) || isShMetachar(c)) {
    fr.atWordStart = true;
    return i + 1;
  }
  if (c === "#" && fr.atWordStart) return pushLineComment(s, i);
  fr.atWordStart = false;
  return i + 1;
}

function shParamStep(s, fr, i) {
  const c = s.text[i];
  if (c === "{") {
    fr.depth++;
    return i + 1;
  }
  if (c === "}") {
    fr.depth--;
    if (fr.depth <= 0) s.stack.pop();
    return i + 1;
  }
  return i + 1;
}

function shArithStep(s, fr, i) {
  const c = s.text[i];
  if (c === "(") {
    fr.depth++;
    return i + 1;
  }
  if (c === ")") {
    fr.depth--;
    if (fr.depth <= 0) s.stack.pop();
    return i + 1;
  }
  if (c === "\n") s.line++;
  return i + 1;
}
