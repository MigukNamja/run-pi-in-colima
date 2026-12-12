import { fold } from "./fold.mjs";
import { tokenize } from "./tokens.mjs";

const CMP_OPS = ["===", "!==", "==", "!=", "<=", ">=", "<", ">"];
const CONSTANTS = new Set(["true", "false", "null", "undefined"]);
const LENGTH_PROP = /(?:\.length|\.size)\s*(>=|>)\s*(-?\d+)\s*$/;

const VACUOUS = [
  /^[\w$.[\]]+\s*(?:===|!==|==|!=)\s*(?:undefined|null)\s*$/,
  /^typeof\s+[\w$.[\]]+\s*(?:===|!==)\s*["']undefined["']\s*$/,
  /^!{1,2}[\w$.]+\s*$/,
  /^Boolean\s*\(.*\)\s*$/,
];

const BARE = /^[\w$.]+$/;

export function isVacuous(src) {
  const s = src.trim();
  if (VACUOUS.some((re) => re.test(s))) return true;
  return BARE.test(s) && !CONSTANTS.has(s);
}

function splitCmp(toks) {
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === "(" || t.t === "[") depth += 1;
    else if (t.t === ")" || t.t === "]") depth -= 1;
    else if (depth === 0 && CMP_OPS.includes(t.v)) return { at: i, op: t.v };
  }
  return null;
}

function hasVariableId(toks) {
  return toks.some((t) => t.t === "id" && !CONSTANTS.has(t.v));
}

export function selfComparison(src) {
  const toks = tokenize(src);
  if (!toks || toks.length < 3) return false;
  const cut = splitCmp(toks);
  if (!cut) return false;
  const left = toks.slice(0, cut.at);
  const right = toks.slice(cut.at + 1);
  if (!left.length || !right.length) return false;
  return hasVariableId(left) && JSON.stringify(left) === JSON.stringify(right);
}

export function alwaysTrueLength(src) {
  const m = LENGTH_PROP.exec(src.trim());
  if (!m) return false;
  const n = Number(m[2]);
  return m[1] === ">=" ? n <= 0 : n <= -1;
}

export function foldsToTrue(src, bindings) {
  const v = fold(src, bindings || {});
  return Boolean(v) && v.k === "lit" && Boolean(v.v);
}

export function classifyCondition(src, bindings) {
  const s = String(src).trim();
  if (selfComparison(s)) return "static";
  if (alwaysTrueLength(s)) return "static";
  if (foldsToTrue(s, bindings)) return "static";
  return isVacuous(s) ? "vacuous" : "ok";
}