import assert from "node:assert/strict";
import { fold } from "./fold.mjs";
import { tokenize } from "./tokens.mjs";

const CMP_OPS = ["===", "!==", "==", "!=", "<=", ">=", "<", ">"];
const CONSTANTS = new Set(["true", "false", "null", "undefined"]);
const LENGTH_PROP = /(?:\.length|\.size)\s*(>=|>)\s*(-?\d+)\s*$/;
const VERDICTS = new Set(["static", "vacuous", "ok"]);

const VACUOUS = [
  /^[\w$.[\]]+\s*(?:===|!==|==|!=)\s*(?:undefined|null)\s*$/,
  /^typeof\s+[\w$.[\]]+\s*(?:===|!==)\s*["']undefined["']\s*$/,
  /^!{1,2}[\w$.]+\s*$/,
  /^Boolean\s*\(.*\)\s*$/,
];

const BARE = /^[\w$.]+$/;

export function isVacuous(src) {
  assert(typeof src === "string", `isVacuous is asked whether the condition ${typeof src} is a guard, and classifyCondition hands it the text between an assert's commas`);
  const s = src.trim();
  const guard = VACUOUS.some((re) => re.test(s));
  const bare = BARE.test(s);
  assert(guard === false || bare === false || CONSTANTS.has(s), `isVacuous matched a guard shape on ${JSON.stringify(s)}, which is also a bare name; the two rules would then count the same condition twice`);
  return guard || (bare && !CONSTANTS.has(s));
}

function splitCmp(toks) {
  assert(Array.isArray(toks), `splitCmp walks ${typeof toks} looking for the operator a condition turns on, and it is handed the tokens tokenize made of one condition`);
  let depth = 0;
  let cut = null;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t === "(" || t.t === "[") depth += 1;
    else if (t.t === ")" || t.t === "]") depth -= 1;
    else if (depth === 0 && CMP_OPS.includes(t.v)) {
      cut = { at: i, op: t.v };
      break;
    }
  }
  assert(cut === null || cut.at > 0, `splitCmp put the comparison of the condition at index ${cut?.at}, so the side to its left is empty and there is nothing to compare`);
  return cut;
}

export function selfComparison(src) {
  assert(typeof src === "string", `selfComparison tokenizes ${typeof src} to see whether both sides of a comparison are the same text`);
  const toks = tokenize(src);
  if (!toks || toks.length < 3) return false;
  const cut = splitCmp(toks);
  if (!cut) return false;
  assert(cut.at < toks.length, `splitCmp put the comparison of "${src}" at index ${cut.at} of a ${toks.length}-token condition, so the right side is a slice of nothing and the condition is called static unread`);
  const left = toks.slice(0, cut.at);
  const right = toks.slice(cut.at + 1);
  if (!left.length || !right.length) return false;
  const variable = left.some((t) => t.t === "id" && !CONSTANTS.has(t.v));
  return variable && JSON.stringify(left) === JSON.stringify(right);
}

export function alwaysTrueLength(src) {
  assert(typeof src === "string", `alwaysTrueLength is handed ${typeof src}, and it matches a .length or .size comparison out of the text of an assert`);
  const m = LENGTH_PROP.exec(src.trim());
  if (!m) return false;
  const n = Number(m[2]);
  assert(Number.isFinite(n), `alwaysTrueLength read "${m[2]}" as the bound of a length comparison and got ${n}, so every condition it is meant to catch would pass as a real check`);
  return m[1] === ">=" ? n <= 0 : n <= -1;
}

export function foldsToTrue(src, bindings) {
  assert(typeof src === "string", `foldsToTrue is asked whether ${typeof src} is true whatever the code under test does, and classifyCondition hands it the condition text`);
  assert(bindings === undefined || typeof bindings === "object", `foldsToTrue folds against ${typeof bindings} bindings, and fold() would look identifiers up in a value with no properties, missing a bound literal`);
  const v = fold(src, bindings || {});
  assert(v === null || typeof v === "object", `fold returned ${JSON.stringify(v)} for "${src}", and the .k read below belongs to a node`);
  return Boolean(v) && v.k === "lit" && Boolean(v.v);
}

export function classifyCondition(src, bindings) {
  assert(bindings === undefined || typeof bindings === "object", `classifyCondition folds "${src}" against ${typeof bindings} bindings, and the fold looks each identifier up in them`);
  const s = String(src).trim();
  const verdict = selfComparison(s) ? "static" : alwaysTrueLength(s) ? "static" : foldsToTrue(s, bindings) ? "static" : isVacuous(s) ? "vacuous" : "ok";
  assert(VERDICTS.has(verdict), `classifyCondition called "${s}" ${JSON.stringify(verdict)}, and the padding gate counts only the verdicts it prints`);
  return verdict;
}