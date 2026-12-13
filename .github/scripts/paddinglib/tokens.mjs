import assert from "node:assert/strict";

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
  assert(QUOTES.has(src[i]), `readString was called at ${i}, where the source has ${JSON.stringify(src[i])}; only a quote character opens a string the lexer can close`);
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
  const out = j < src.length ? { tok: { t: "str", v: val }, next: j + 1 } : null;
  assert(out === null || out.next <= src.length, `readString closed the string opened at ${i} at ${out?.next}, one past the end of a ${src.length}-character source`);
  return out;
}

function readNumber(src, i) {
  assert(/[0-9]/.test(src[i]), `readNumber was called at ${i}, where the source has ${JSON.stringify(src[i])}; only a digit opens a number the fold can evaluate`);
  let j = i;
  while (j < src.length && /[0-9._]/.test(src[j])) j += 1;
  const n = Number(src.slice(i, j));
  const out = Number.isNaN(n) ? null : { tok: { t: "num", v: n }, next: j };
  assert(out === null || out.next <= src.length, `readNumber read "${src.slice(i, j)}" as ${n} and put the next offset at ${out?.next}, past the end of a ${src.length}-character source`);
  return out;
}

function readIdent(src, i) {
  assert(/[A-Za-z_$]/.test(src[i]), `readIdent was called at ${i}, where the source has ${JSON.stringify(src[i])}; only a letter, underscore or dollar sign opens an identifier`);
  let j = i;
  while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
  const name = src.slice(i, j);
  assert(/^[A-Za-z_$][\w$]*$/.test(name), `readIdent lexed ${JSON.stringify(name)} from offset ${i}, which is not an identifier, and bindings are keyed on exactly these names`);
  return { tok: { t: "id", v: name }, next: j };
}

function readToken(src, i) {
  assert(i < src.length, `readToken was asked for the token at ${i} of a ${src.length}-character source, an offset no character of it has`);
  const c = src[i];
  const three = src.slice(i, i + 3);
  const two = src.slice(i, i + 2);
  const r = CMP3.includes(three)
    ? { tok: { t: "op", v: three }, next: i + 3 }
    : DOUBLE.includes(two)
      ? { tok: { t: "op", v: two }, next: i + 2 }
      : QUOTES.has(c)
        ? readString(src, i)
        : /[0-9]/.test(c)
          ? readNumber(src, i)
          : /[A-Za-z_$]/.test(c)
            ? readIdent(src, i)
            : STRUCTURAL.has(c)
              ? { tok: { t: c, v: c }, next: i + 1 }
              : OP_SINGLE.has(c)
                ? { tok: { t: "op", v: c }, next: i + 1 }
                : null;
  assert(r === null || r.next > i, `readToken lexed ${JSON.stringify(r?.tok)} at ${i} and left the next offset at ${r?.next}, so tokenize would read the same character again for ever`);
  return r;
}

export function tokenize(src) {
  assert(typeof src === "string", `tokenize lexes ${typeof src} as the text of an assertion condition, and there are no characters to read off it`);
  const out = [];
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i])) {
      i += 1;
      continue;
    }
    const r = readToken(src, i);
    if (!r) return null;
    assert(r.next > i, `tokenize lexed ${JSON.stringify(r)} at ${i} and did not move past it, so the loop below never reaches the end of the source`);
    out.push(r.tok);
    i = r.next;
  }
  return out;
}

export function skipBalanced(toks, i, open, close) {
  assert(open === "(" || open === "[", `skipBalanced was asked to balance from ${JSON.stringify(open)}, and the only brackets the fold skips are a call and an index`);
  let depth = 0;
  let end = -1;
  let j = i;
  while (j < toks.length) {
    if (toks[j].t === open) depth += 1;
    if (toks[j].t === close) depth -= 1;
    if (depth === 0) {
      end = j + 1;
      break;
    }
    j += 1;
  }
  assert(end === -1 || (end > i && end <= toks.length), `skipBalanced closed the ${open} at ${i} at ${end}, which is not past the opener and inside the ${toks.length}-token list`);
  return end;
}