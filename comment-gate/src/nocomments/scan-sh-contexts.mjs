/**
 * scan-sh-contexts.mjs — the shell lexer's pushed-frame contexts (double
 * quote, ANSI-C, backtick, parameter expansion, arithmetic) and the special
 * characters that open them; the code context and the main loop stay in
 * scan-sh.mjs.
 */

import assert from "node:assert/strict";
import { pushLineComment } from "./spans.mjs";
import { isShMetachar, isShSpace } from "./scan-sh-chars.mjs";

export function shDoubleQuote(s, fr, i) {
  assert(s.text[i] === '"', `the dq frame was pushed at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the double quote that opens the string — shSpecial routes a quote here only at the opener`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the quote was read at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  s.stack.push({ type: "dq" });
  fr.atWordStart = false;
  return i + 1;
}

export function shDollar(s, fr, i) {
  assert(s.text[i] === "$", `the expansion was scanned from offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the "$" that opens one — shSpecial routes a dollar here only at the character`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the dollar was read at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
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
  assert(Array.isArray(s.stack), `the frame was pushed onto ${typeof s.stack}, not the context stack — the shell lexers carry the open contexts there`);
  assert(typeof frame === "object" && frame !== null && typeof frame.type === "string", `the pushed frame is ${JSON.stringify(frame)}, not a context frame — shDollar and its peers push a frame the SH_CONTEXTS map dispatches on by type`);
  s.stack.push(frame);
  fr.atWordStart = false;
}

export function shBacktickOpen(s, fr, i) {
  assert(s.text[i] === "`", `the backtick frame was pushed at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the backtick that opens the substitution — shSpecial routes a backtick here only at the opener`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the backtick was read at offset ${i} of the ${s.n}-unit text — the code context steps it inside the text`);
  s.stack.push({ type: "backtick", atWordStart: true });
  fr.atWordStart = false;
  return i + 1;
}

export function shDqStep(s, fr, i) {
  assert(s.stack[s.stack.length - 1] === fr, `the dq step ran for frame ${JSON.stringify(fr.type)}, which is no longer the top of the stack — scanSh dispatches the top frame's step with the frame it read`);
  assert(fr.type === "dq", `the dq step ran while the dispatched frame is ${JSON.stringify(fr.type)}, not a dq frame — scanSh dispatches the step of the frame on top of the stack`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the dq step read at offset ${i} of the ${s.n}-unit text — the context walk steps it inside the text`);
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
  assert(s.text[i] === "\\", `the dq escape was read at offset ${i}, which reads ${JSON.stringify(s.text[i])}, not a backslash — shDqStep and shAnsiStep route an escape here only at the character`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the escape was read at offset ${i} of the ${s.n}-unit text — the context walk steps it inside the text`);
  if (s.text[i + 1] === "\n") s.line++;
  return i + 2;
}

function shDqDollar(s, i) {
  assert(s.text[i] === "$", `the in-string expansion was scanned from offset ${i}, which reads ${JSON.stringify(s.text[i])}, not the "$" that opens one — shDqStep routes a dollar here only at the character`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the dollar was read at offset ${i} of the ${s.n}-unit text — the context walk steps it inside the text`);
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
  assert(s.stack[s.stack.length - 1] === fr, `the ansi step ran for frame ${JSON.stringify(fr.type)}, which is no longer the top of the stack — scanSh dispatches the top frame's step with the frame it read`);
  assert(fr.type === "ansi", `the ansi step ran while the dispatched frame is ${JSON.stringify(fr.type)}, not an ansi frame — scanSh dispatches the step of the frame on top of the stack`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the ansi step read at offset ${i} of the ${s.n}-unit text — the context walk steps it inside the text`);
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
  const top = s.stack[s.stack.length - 1];
  assert(top.type === "backtick", `the backtick step ran while the top frame is ${JSON.stringify(top.type)}, not a backtick frame — scanSh dispatches the step of the frame on top of the stack`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the backtick step read at offset ${i} of the ${s.n}-unit text — the context walk steps it inside the text`);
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
  assert(s.stack[s.stack.length - 1] === fr, `the param step ran for frame ${JSON.stringify(fr)}, which is no longer the top of the stack — scanSh dispatches the top frame's step with the frame it read`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the param step read at offset ${i} of the ${s.n}-unit text — the context walk steps it inside the text`);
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
  assert(s.stack[s.stack.length - 1] === fr, `the arith step ran for frame ${JSON.stringify(fr)}, which is no longer the top of the stack — scanSh dispatches the top frame's step with the frame it read`);
  assert(Number.isInteger(i) && i >= 0 && i < s.n, `the arith step read at offset ${i} of the ${s.n}-unit text — the context walk steps it inside the text`);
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
