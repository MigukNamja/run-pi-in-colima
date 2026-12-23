import assert from "node:assert/strict";
import { PREC, BIN, OP_PREFIX, tokenize, skipBalanced } from "./tokens.mjs";

const CONSTANTS = { true: true, false: false, null: null, undefined: undefined };
const CLOSER = { "[": "]", "(": ")" };
const PREFIX = { "!": (v) => !v, "-": (v) => -v, "~": (v) => ~v };

function prefixOpOf(t) {
  assert(t === undefined || (typeof t === "object" && t !== null), `prefixOpOf is asked about ${JSON.stringify(t)}, and only a token or the end of the list has a type to read an operator off`);
  const op = !t ? null : t.t === "op" && OP_PREFIX.has(t.v) ? t.v : t.t === "id" && t.v === "typeof" ? "typeof" : null;
  assert(op === null || op === "typeof" || OP_PREFIX.has(op), `prefixOpOf read ${JSON.stringify(t)} as the prefix operator ${JSON.stringify(op)}, and applyPrefix applies nothing but !, -, ~ and typeof`);
  return op;
}

function readPrimary(st) {
  assert(Number.isInteger(st.i), `readPrimary reads st.toks[${st.i}] of a ${st.toks.length}-token list, and a cursor that is not a whole number reads a slot no token occupies`);
  assert(st.i <= st.toks.length, `readPrimary starts at st.toks[${st.i}] past the end of a ${st.toks.length}-token list, so it reports an opaque value for a token that was never lexed`);
  assert(typeof st.bindings === "object", `readPrimary resolves identifiers against st.bindings, which is ${typeof st.bindings}; the lookup below would throw inside the fold instead of reporting what it cannot know`);
  const t = st.toks[st.i];
  if (!t) return { k: "opaque" };
  if (t.t === "num" || t.t === "str") {
    st.i += 1;
    return { k: "lit", v: t.v };
  }
  if (t.t === "id") {
    st.i += 1;
    if (Object.hasOwn(CONSTANTS, t.v)) return { k: "lit", v: CONSTANTS[t.v] };
    if (Object.hasOwn(st.bindings, t.v)) return st.bindings[t.v];
  }
  return { k: "opaque" };
}

function applyPrefix(ops, v) {
  assert(Array.isArray(ops), `applyPrefix is handed ${JSON.stringify(ops)} as the prefix operators gathered before one operand, and a non-array throws instead of reporting what it cannot know`);
  assert(v !== null && typeof v === "object", `applyPrefix is about to apply ${JSON.stringify(ops)} to ${JSON.stringify(v)}, and only a node has the .k the loop below reads`);
  let out = v;
  for (let j = ops.length - 1; j >= 0; j -= 1) {
    if (out.k !== "lit") return { k: "opaque" };
    out = ops[j] === "typeof" ? { k: "lit", v: typeof out.v } : { k: "lit", v: PREFIX[ops[j]](out.v) };
  }
  assert(out !== null && typeof out === "object", `applyPrefix applied ${JSON.stringify(ops)} and ended on ${JSON.stringify(out)}, which is not the node climb reads .k off`);
  return out;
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

function gatherPrefix(st) {
  const ops = [];
  let op = prefixOpOf(st.toks[st.i]);
  while (op !== null && ops.length <= st.toks.length) {
    ops.push(op);
    st.i += 1;
    op = prefixOpOf(st.toks[st.i]);
  }
  assert(ops.length <= st.toks.length, `gatherPrefix read ${ops.length} prefix operators off a ${st.toks.length}-token list, one operator per token and then some, so it never reached a token that is not one`);
  assert(st.i <= st.toks.length, `gatherPrefix stopped at st.toks[${st.i}], past the end of the ${st.toks.length}-token list it read its ${ops.length} operators from`);
  return ops;
}

function readAtom(st) {
  const head = readPrimary(st);
  const member = readPostfix(st);
  assert(st.i <= st.toks.length, `readAtom left the cursor at ${st.i} in a ${st.toks.length}-token list, so the operator climb looks at next is past the expression`);
  assert(member === null || typeof member === "boolean", `readAtom read ${JSON.stringify(member)} as the postfix verdict, and only a member seen, no member, or an unbalanced one is a verdict`);
  return member === null || member ? { k: "opaque" } : head;
}

function settles(op, left, right) {
  assert(typeof op === "string" && op.length > 0, `settles judges operator ${JSON.stringify(op)}, and the branch below tests the operator by its exact spelling, so an empty operator would be governed as "||" and hand back an operand the source never joined with that operator`);
  assert(left !== null && left !== undefined, `climb handed settles ${String(left)} as the left operand, and the test below reads its .k and .v to see whether the literal's truthiness — not its equality to a boolean — governs which operand the fold returns`);
  if (left.k !== "lit" || (op !== "||" && op !== "&&")) return null;
  const truthy = Boolean(left.v);
  return op === "&&" ? (truthy ? right : left) : (truthy ? left : right);
}

function binds(st, floor) {
  const t = st.toks[st.i];
  const prec = t && t.t === "op" ? PREC[t.v] : undefined;
  assert(Number.isInteger(st.i) && st.i <= st.toks.length, `binds looks for the operator that binds at floor ${floor} at st.toks[${st.i}], an offset outside the ${st.toks.length}-token list it was handed`);
  assert(prec === undefined || (Number.isInteger(prec) && prec >= 1), `binds read precedence ${String(prec)} for the operator at st.toks[${st.i}], and PREC starts at 1, so a floor below it would pull a weaker operator inside the group it closes`);
  return prec !== undefined && prec >= floor ? prec : null;
}

function openOperand(st, s) {
  const ops = gatherPrefix(st);
  const t = st.toks[st.i];
  if (t && t.t === "(") {
    st.i += 1;
    s.stack.push({ kind: "group", ops, floor: s.floor });
    s.floor = 1;
    assert(s.stack.length <= st.toks.length, `openOperand opened ${s.stack.length} frames off a ${st.toks.length}-token list, more frames than a token can open, so the group loop never reaches its closer`);
    return true;
  }
  s.value = applyPrefix(ops, readAtom(st));
  assert(s.value !== null && typeof s.value === "object", `openOperand folded ${JSON.stringify(ops)} over one atom and ended on ${JSON.stringify(s.value)}, which is not a node the frames below read .k off`);
  return false;
}

function closeGroup(st, s, top) {
  assert(top.kind === "group", `closeGroup was handed a ${JSON.stringify(top.kind)} frame, and only a group frame carries the prefix operators to reapply over its closer`);
  assert(Array.isArray(top.ops), `closeGroup reapplies ${JSON.stringify(top.ops)} over the group it closes, and a non-array throws instead of reporting what it cannot know`);
  const close = st.toks[st.i];
  const closed = Boolean(close && close.v === ")");
  if (closed) st.i += 1;
  const member = readPostfix(st);
  s.value = !closed || member === null || member ? { k: "opaque" } : applyPrefix(top.ops, s.value);
  s.floor = top.floor;
  assert(closed || !close || close.v !== ")", `closeGroup closed the group at st.toks[${st.i}] on ${JSON.stringify(close?.v)}, a token that is not its closer, over a ${st.toks.length}-token list`);
  assert(st.i <= st.toks.length, `closeGroup closed the group opened before st.toks[${st.i}] and left the cursor at ${st.i}, past the end of the ${st.toks.length}-token list`);
  return true;
}

function unwind(st, s) {
  const top = s.stack[s.stack.length - 1];
  if (!top) return false;
  assert(top.kind === "group" || top.kind === "op", `unwind popped a ${JSON.stringify(top.kind)} frame, and the stack holds only group and operator frames`);
  s.stack.pop();
  if (top.kind === "group") return closeGroup(st, s, top);
  const right = s.value;
  const folded = top.left.k === "lit" && right.k === "lit" ? { k: "lit", v: BIN[top.op](top.left.v, right.v) } : { k: "opaque" };
  const v = settles(top.op, top.left, right) ?? folded;
  s.value = v.k === "lit" ? v : { k: "opaque" };
  s.floor = top.floor;
  assert(typeof s.value === "object", `unwind folded "${top.left.k} ${top.op} ${right.k}" into ${JSON.stringify(s.value)}, and climb reads the .k of what a frame hands back`);
  return true;
}

function climb(st, minPrec) {
  assert(minPrec >= 1, `climb was asked to bind at precedence ${minPrec}, and PREC starts at 1, so a lower floor pulls a weaker operator inside the group it is meant to close`);
  assert(Array.isArray(st.toks), `climb binds operators out of ${typeof st.toks}, and the frame loop below reads a token list it was never handed`);
  const s = { stack: [], floor: minPrec, value: null };
  let wantOperand = true;
  let spun = 0;
  for (; spun <= st.toks.length * 4 + 8; spun += 1) {
    if (wantOperand) {
      wantOperand = openOperand(st, s);
      continue;
    }
    const prec = binds(st, s.floor);
    if (prec !== null) {
      const op = st.toks[st.i].v;
      st.i += 1;
      s.stack.push({ kind: "op", op, left: s.value, floor: s.floor });
      s.floor = prec + 1;
      assert(s.stack.length <= st.toks.length, `climb opened ${s.stack.length} operator frames off a ${st.toks.length}-token list, more than a token can open, so the unwind never reaches the bottom`);
      wantOperand = true;
      continue;
    }
    if (!unwind(st, s)) break;
  }
  assert(spun <= st.toks.length * 4 + 8, `climb took ${spun} steps over a ${st.toks.length}-token list at precedence ${minPrec}, more steps than a token can open and close a frame`);
  assert(s.value !== null && typeof s.value === "object", `climb ended on ${JSON.stringify(s.value)}, and fold() and rules.mjs both read the .k of the node it hands back`);
  return s.value;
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