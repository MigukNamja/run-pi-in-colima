import assert from "node:assert/strict";
import { PREC, BIN, OP_PREFIX, tokenize, skipBalanced } from "./tokens.mjs";

const CONSTANTS = { true: true, false: false, null: null, undefined: undefined };
const CLOSER = { "[": "]", "(": ")" };

function primary(st) {
  assert(Number.isInteger(st.i), `primary reads st.toks[${st.i}] of a ${st.toks.length}-token list, and a cursor that is not a whole number reads a slot no token occupies`);
  assert(st.i <= st.toks.length, `primary starts at st.toks[${st.i}] past the end of a ${st.toks.length}-token list, so it reports an opaque value for a token that was never lexed`);
  assert(typeof st.bindings === "object", `primary resolves identifiers against st.bindings, which is ${typeof st.bindings}; the lookup below would throw inside the fold instead of reporting what it cannot know`);
  const t = st.toks[st.i];
  if (!t) return { k: "opaque" };
  if (t.t === "num") {
    st.i += 1;
    return { k: "lit", v: t.v };
  }
  if (t.t === "str") {
    st.i += 1;
    return { k: "lit", v: t.v };
  }
  if (t.t === "(") {
    st.i += 1;
    const v = climb(st, 1);
    const close = st.toks[st.i];
    if (!close || close.v !== ")") return { k: "opaque" };
    st.i += 1;
    return v;
  }
  if (t.t === "id") {
    st.i += 1;
    if (Object.hasOwn(CONSTANTS, t.v)) return { k: "lit", v: CONSTANTS[t.v] };
    if (Object.hasOwn(st.bindings, t.v)) return st.bindings[t.v];
  }
  return { k: "opaque" };
}

function postfixEnd(st, t) {
  assert(st.toks[st.i] === t, `postfixEnd is asked about ${JSON.stringify(t.v)}, which is not the token at st.toks[${st.i}]; the index it returns would move the cursor past a token the fold never looked at`);
  let end;
  if (t.t === ".") {
    const id = st.toks[st.i + 1];
    end = id?.t === "id" ? st.i + 2 : null;
  } else if (CLOSER[t.t]) {
    const n = skipBalanced(st.toks, st.i, t.t, CLOSER[t.t]);
    end = n < 0 ? null : n;
  } else {
    end = undefined;
  }
  assert(end === undefined || end === null || (Number.isInteger(end) && end > st.i && end <= st.toks.length), `postfixEnd put the cursor at ${end} after the "${t.v}" that follows a primary, which is not a slot inside the ${st.toks.length}-token list`);
  return end;
}

function readPostfix(st) {
  assert(Number.isInteger(st.i), `readPostfix starts its cursor at ${st.i} in a ${st.toks.length}-token list, so it reads a member off a slot no token occupies`);
  const at = st.i;
  let sawMember = false;
  let end;
  let spun = 0;
  for (; spun <= st.toks.length; spun += 1) {
    const t = st.toks[st.i];
    if (!t) {
      end = sawMember;
      break;
    }
    const step = postfixEnd(st, t);
    if (step === undefined) {
      end = sawMember;
      break;
    }
    if (step === null) {
      end = null;
      break;
    }
    st.i = step;
    sawMember = true;
  }
  assert(spun <= st.toks.length, `readPostfix spun ${spun} times over a ${st.toks.length}-token list without the cursor settling on a slot no postfix reads, so the same postfix folds again and the fold never ends`);
  assert(st.i >= at, `readPostfix moved the cursor from ${at} back to ${st.i} while reading the postfixes of one expression`);
  return end;
}

function memberExpr(st) {
  const head = primary(st);
  const sawMember = readPostfix(st);
  assert(typeof head === "object", `primary handed memberExpr ${JSON.stringify(head)} as the head of the expression, and climb reads the .k and .v of such a node`);
  const v = sawMember === null || sawMember ? { k: "opaque" } : head;
  assert(st.i <= st.toks.length, `memberExpr left the cursor at ${st.i} in a ${st.toks.length}-token list, so the operator climb looks at next is past the expression`);
  return v;
}

function unaryExpr(st) {
  assert(Number.isInteger(st.i), `unaryExpr looks for a prefix operator at st.toks[${st.i}] of a ${st.toks.length}-token list`);
  const t = st.toks[st.i];
  if (!t) return memberExpr(st);
  const op = t.t === "op" && OP_PREFIX.has(t.v) ? t.v : t.t === "id" && t.v === "typeof" ? "typeof" : null;
  if (!op) return memberExpr(st);
  st.i += 1;
  const v = unaryExpr(st);
  assert(typeof v === "object", `unaryExpr applied "${op}" to ${JSON.stringify(v)}, and the node below the operator is what decides whether the result is a literal`);
  if (v.k !== "lit") return { k: "opaque" };
  if (op === "typeof") return { k: "lit", v: typeof v.v };
  return { k: "lit", v: PREFIX[op](v.v) };
}

const PREFIX = { "!": (v) => !v, "-": (v) => -v, "~": (v) => ~v };

function settles(op, left, right) {
  assert(typeof op === "string" && op.length > 0, `settles judges operator ${JSON.stringify(op)}, and an empty operator compares equal to the boolean test below and governs on the wrong branch`);
  assert(left !== null && left !== undefined, `climb handed settles ${String(left)} as the left operand, and the test below reads its .k and .v to see whether a literal governs`);
  if (left.k !== "lit" || (op !== "||" && op !== "&&")) return null;
  return left.v === (op === "&&") ? right : left;
}

function climb(st, minPrec) {
  assert(minPrec >= 1, `climb was asked to bind at precedence ${minPrec}, and PREC starts at 1, so a lower floor pulls a weaker operator inside the group it is meant to close`);
  let left = unaryExpr(st);
  let spun = 0;
  for (; spun <= st.toks.length; spun += 1) {
    const t = st.toks[st.i];
    const prec = t && t.t === "op" ? PREC[t.v] : undefined;
    if (prec === undefined || prec < minPrec) break;
    st.i += 1;
    const right = climb(st, prec + 1);
    const folded = left.k === "lit" && right.k === "lit" ? { k: "lit", v: BIN[t.v](left.v, right.v) } : { k: "opaque" };
    const v = settles(t.v, left, right) ?? folded;
    left = v.k === "lit" ? v : { k: "opaque" };
  }
  assert(spun <= st.toks.length, `climb bound ${spun} operators off a ${st.toks.length}-token list at precedence ${minPrec}, so the climb consumed an operator per token and still found one to bind`);
  assert(typeof left === "object", `climb returned ${JSON.stringify(left)}, and fold() and memberExpr both read the .k and .v of the node it hands back`);
  return left;
}

export function fold(src, bindings) {
  assert(typeof src === "string", `fold is handed ${typeof src} as the text of an assertion condition, and tokenize reads characters off nothing`);
  const toks = tokenize(src);
  if (!toks || !toks.length) return null;
  const given = bindings || {};
  const st = { toks, i: 0, bindings: {} };
  for (const name of Object.keys(given)) {
    const value = given[name];
    st.bindings[name] = value !== null && typeof value === "object" ? value : { k: "opaque" };
  }
  const v = climb(st, 1);
  assert(typeof v === "object", `fold read all ${toks.length} tokens of "${src}" and ended on ${JSON.stringify(v)}; rules.mjs tests the .k of what comes back`);
  return st.i === toks.length ? v : null;
}