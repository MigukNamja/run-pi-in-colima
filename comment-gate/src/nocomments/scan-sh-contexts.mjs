/**
 * scan-sh-contexts.mjs — the shell lexer's pushed-frame contexts (double
 * quote, ANSI-C, backtick, parameter expansion, arithmetic) and the special
 * characters that open them; the code context and the main loop stay in
 * scan-sh.mjs.
 */

import { pushLineComment } from "./spans.mjs";
import { isShMetachar, isShSpace } from "./scan-sh-chars.mjs";

export function shDoubleQuote(s, fr, i) {
  s.stack.push({ type: "dq" });
  fr.atWordStart = false;
  return i + 1;
}

export function shDollar(s, fr, i) {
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

export function shBacktickOpen(s, fr, i) {
  s.stack.push({ type: "backtick", atWordStart: true });
  fr.atWordStart = false;
  return i + 1;
}

export function shDqStep(s, fr, i) {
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

export function shAnsiStep(s, fr, i) {
  const c = s.text[i];
  if (c === "\\") return shDqBackslash(s, i);
  if (c === "'") {
    s.stack.pop();
    return i + 1;
  }
  if (c === "\n") s.line++;
  return i + 1;
}

export function shBacktickStep(s, fr, i) {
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

export function shParamStep(s, fr, i) {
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

export function shArithStep(s, fr, i) {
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
