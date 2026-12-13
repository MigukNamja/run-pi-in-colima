import { PREC, BIN, OP_PREFIX, tokenize, skipBalanced } from "./tokens.mjs";

const CONSTANTS = { true: true, false: false, null: null, undefined: undefined };

const lit = (v) => ({ k: "lit", v });
const opaque = () => ({ k: "opaque" });
const isLit = (x) => Boolean(x) && x.k === "lit";

function primary(st) {
  const t = st.toks[st.i];
  if (!t) return opaque();
  if (t.t === "num") {
    st.i += 1;
    return lit(t.v);
  }
  if (t.t === "str") {
    st.i += 1;
    return lit(t.v);
  }
  if (t.t === "(") {
    st.i += 1;
    const v = climb(st, 1);
    const close = st.toks[st.i];
    if (!close || close.v !== ")") return opaque();
    st.i += 1;
    return v;
  }
  if (t.t === "id") {
    st.i += 1;
    if (Object.hasOwn(CONSTANTS, t.v)) return lit(CONSTANTS[t.v]);
    if (Object.hasOwn(st.bindings, t.v)) return st.bindings[t.v];
  }
  return opaque();
}

function postfixEnd(st, t) {
  if (t.t === ".") {
    const id = st.toks[st.i + 1];
    return id && id.t === "id" ? st.i + 2 : null;
  }
  if (t.t === "[" || t.t === "(") {
    const n = skipBalanced(st.toks, st.i, t.t, t.t === "[" ? "]" : ")");
    return n < 0 ? null : n;
  }
  return undefined;
}

function readPostfix(st) {
  let sawMember = false;
  for (;;) {
    const t = st.toks[st.i];
    if (!t) return sawMember;
    const end = postfixEnd(st, t);
    if (end === undefined) return sawMember;
    if (end === null) return null;
    st.i = end;
    sawMember = true;
  }
}

function memberExpr(st) {
  const head = primary(st);
  const sawMember = readPostfix(st);
  if (sawMember === null) return opaque();
  return sawMember ? opaque() : head;
}

function prefixOp(st) {
  const t = st.toks[st.i];
  if (!t) return null;
  if (t.t === "op" && OP_PREFIX.has(t.v)) return t.v;
  return t.t === "id" && t.v === "typeof" ? "typeof" : null;
}

const PREFIX = { "!": (v) => !v, "-": (v) => -v, "~": (v) => ~v };

function unaryExpr(st) {
  const op = prefixOp(st);
  if (!op) return memberExpr(st);
  st.i += 1;
  const v = unaryExpr(st);
  if (!isLit(v)) return opaque();
  if (op === "typeof") return lit(typeof v.v);
  return lit(PREFIX[op](v.v));
}

function settles(op, left, right) {
  if (!isLit(left) || (op !== "||" && op !== "&&")) return null;
  return left.v === (op === "&&") ? right : left;
}

function binOp(op, left, right) {
  const short = settles(op, left, right);
  const both = isLit(left) && isLit(right) ? lit(BIN[op](left.v, right.v)) : null;
  const v = short === null ? both : short;
  return isLit(v) ? v : opaque();
}

function climb(st, minPrec) {
  let left = unaryExpr(st);
  for (;;) {
    const t = st.toks[st.i];
    const prec = t && t.t === "op" ? PREC[t.v] : undefined;
    if (prec === undefined || prec < minPrec) return left;
    st.i += 1;
    const right = climb(st, prec + 1);
    left = binOp(t.v, left, right);
  }
}

export function fold(src, bindings) {
  const toks = tokenize(src);
  if (!toks || !toks.length) return null;
  const st = { toks, i: 0, bindings: bindings || {} };
  const v = climb(st, 1);
  return st.i === toks.length ? v : null;
}