const CMP3 = ["===", "!=="];
const CMP2 = ["==", "!=", "<=", ">=", "<", ">"];
const LOGIC = ["&&", "||", "??"];
const DOUBLE = [...CMP2, ...LOGIC];
const QUOTES = new Set(['"', "'", "`"]);
const STRUCTURAL = new Set(["(", ")", "[", "]", ",", "."]);
const OP_SINGLE = new Set(["!", "-", "~", "*", "/", "%", "<", ">", "+"]);

export const PREC = {
  "??": 1, "||": 1, "&&": 2,
  "==": 3, "!=": 3, "===": 3, "!==": 3,
  "<": 4, ">": 4, "<=": 4, ">=": 4,
  "+": 5, "-": 5, "*": 6, "/": 6, "%": 6,
};

export const BIN = {
  "===": (a, b) => a === b,
  "!==": (a, b) => a !== b,
  "==": (a, b) => a == b,
  "!=": (a, b) => a != b,
  "<": (a, b) => a < b,
  ">": (a, b) => a > b,
  "<=": (a, b) => a <= b,
  ">=": (a, b) => a >= b,
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => a / b,
  "%": (a, b) => a % b,
  "&&": (a, b) => Boolean(a) && Boolean(b),
  "||": (a, b) => Boolean(a) || Boolean(b),
  "??": (a, b) => a ?? b,
};

export const OP_PREFIX = new Set(["!", "-", "~"]);

function readString(src, i) {
  const q = src[i];
  let j = i + 1;
  let val = "";
  while (j < src.length && src[j] !== q) {
    if (src[j] === "\\") {
      val += src[j + 1];
      j += 2;
      continue;
    }
    val += src[j];
    j += 1;
  }
  return j < src.length ? { tok: { t: "str", v: val }, next: j + 1 } : null;
}

function readNumber(src, i) {
  let j = i;
  while (j < src.length && /[0-9._]/.test(src[j])) j += 1;
  const n = Number(src.slice(i, j));
  return Number.isNaN(n) ? null : { tok: { t: "num", v: n }, next: j };
}

function readIdent(src, i) {
  let j = i;
  while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
  return { tok: { t: "id", v: src.slice(i, j) }, next: j };
}

function readToken(src, i) {
  const c = src[i];
  const three = src.slice(i, i + 3);
  if (CMP3.includes(three)) return { tok: { t: "op", v: three }, next: i + 3 };
  const two = src.slice(i, i + 2);
  if (DOUBLE.includes(two)) return { tok: { t: "op", v: two }, next: i + 2 };
  if (QUOTES.has(c)) return readString(src, i);
  if (/[0-9]/.test(c)) return readNumber(src, i);
  if (/[A-Za-z_$]/.test(c)) return readIdent(src, i);
  if (STRUCTURAL.has(c)) return { tok: { t: c, v: c }, next: i + 1 };
  if (OP_SINGLE.has(c)) return { tok: { t: "op", v: c }, next: i + 1 };
  return null;
}

export function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i])) {
      i += 1;
      continue;
    }
    const r = readToken(src, i);
    if (!r) return null;
    out.push(r.tok);
    i = r.next;
  }
  return out;
}

export function skipBalanced(toks, i, open, close) {
  let depth = 0;
  let j = i;
  while (j < toks.length) {
    if (toks[j].t === open) depth += 1;
    if (toks[j].t === close) depth -= 1;
    if (depth === 0) return j + 1;
    j += 1;
  }
  return -1;
}