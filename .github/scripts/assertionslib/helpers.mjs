import assert from "node:assert/strict";
import { matchForward } from "./blocks.mjs";

const RE_ASSERT = /(?<![\w$.])assert(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\(/;
const RE_EXPECT = /(?<![\w$.])expect\s*\(/;
const RE_TASSERT = /(?<![\w$.])t\s*\.\s*assert/;
const RE_CALL = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
const NON_HELPER = new Set([
  "test", "it", "assert", "expect", "t", "if", "for", "while", "switch",
  "catch", "function", "return", "new", "typeof", "await", "yield", "do",
  "else", "throw", "in", "of", "delete", "void", "case", "with", "class",
]);

const HELPER_DEPTH_LIMIT = 12;

export function hasAssertionToken(maskedSpan) {
  assert(typeof maskedSpan === "string", "scanning needs masked source text, not a raw value");
  const found = RE_ASSERT.test(maskedSpan) || RE_EXPECT.test(maskedSpan) || RE_TASSERT.test(maskedSpan);
  assert(typeof found === "boolean", "the token verdict feeds a boolean branch in callers");
  return found;
}

export function helperCallsIn(maskedSpan) {
  assert(typeof maskedSpan === "string", "scanning needs masked source text, not a raw value");
  const names = new Set();
  for (const m of maskedSpan.matchAll(RE_CALL)) {
    if (!NON_HELPER.has(m[1])) names.add(m[1]);
  }
  const ordered = [...names];
  assert(Array.isArray(ordered), `call names are iterated in order, got ${typeof ordered}`);
  return ordered;
}

function functionDeclAt(name, masked) {
  assert(typeof name === "string", "a declaration is looked up by its identifier text");
  assert(typeof masked === "string", "declaration offsets index into the masked source text");
  const fn = new RegExp(`(?<![\\w$.])(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(masked);
  if (!fn) return null;
  const openParen = fn.index + fn[0].length - 1;
  const closeParen = matchForward(masked, openParen, "(", ")");
  if (closeParen < 0) return null;
  const bodyOpen = masked.indexOf("{", closeParen + 1);
  if (bodyOpen < 0) return null;
  const bodyClose = matchForward(masked, bodyOpen, "{", "}");
  if (bodyClose < 0) return null;
  return { bodyStart: bodyOpen + 1, bodyEnd: bodyClose, declStart: fn.index };
}

function arrowDeclAt(name, masked) {
  assert(typeof name === "string", "a declaration is looked up by its identifier text");
  assert(typeof masked === "string", "declaration offsets index into the masked source text");
  const arrowRe = new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>`);
  const arrow = arrowRe.exec(masked);
  if (!arrow) return null;
  let k = arrow.index + arrow[0].length;
  while (k < masked.length && /\s/.test(masked[k])) k++;
  if (masked[k] === "{") {
    const bodyClose = matchForward(masked, k, "{", "}");
    if (bodyClose < 0) return null;
    return { bodyStart: k + 1, bodyEnd: bodyClose, declStart: arrow.index };
  }
  const lineEnd = masked.indexOf("\n", k);
  return { bodyStart: k, bodyEnd: lineEnd < 0 ? masked.length : lineEnd, declStart: arrow.index };
}

export function resolveDeclaration(name, masked) {
  assert(typeof name === "string", "a declaration is looked up by its identifier text");
  assert(typeof masked === "string", "declaration offsets index into the masked source text");
  const decl = functionDeclAt(name, masked) ?? arrowDeclAt(name, masked);
  assert(decl === null || decl.bodyEnd <= masked.length, `declaration body must end inside masked of ${masked.length}, got ${decl?.bodyEnd}`);
  return decl;
}

function bodyOf(decl, masked) {
  assert(decl.bodyStart <= decl.bodyEnd, `body cannot end before it starts: ${decl.bodyStart} > ${decl.bodyEnd}`);
  assert(typeof masked === "string", "declaration offsets index into the masked source text");
  const body = masked.slice(decl.bodyStart, decl.bodyEnd);
  assert(body.length <= masked.length, `slice of ${body.length} cannot outgrow masked of ${masked.length}`);
  return body;
}

function expandFrontier(frontier, masked, visited) {
  assert(Array.isArray(frontier), `the frontier is walked in discovery order, got ${typeof frontier}`);
  assert(visited instanceof Set, "visited is probed by declaration offset, so it must be a Set");
  assert(typeof masked === "string", "declaration offsets index into the masked source text");
  const next = [];
  for (const { names, chain } of frontier) {
    for (const name of names) {
      const decl = resolveDeclaration(name, masked);
      if (!decl || visited.has(decl.declStart)) continue;
      visited.add(decl.declStart);
      const body = bodyOf(decl, masked);
      const path = [...chain, name];
      if (hasAssertionToken(body)) return { found: path, next };
      next.push({ names: helperCallsIn(body), chain: path });
    }
  }
  return { found: null, next };
}

export function helperAsserts(names, masked, depth = 0, visited = new Set()) {
  assert(Array.isArray(names), `call names are iterated in order, got ${typeof names}`);
  assert(typeof masked === "string", "declaration offsets index into the masked source text");
  assert(visited instanceof Set, "visited is probed by declaration offset, so it must be a Set");
  const seen = new Set(visited);
  let frontier = [{ names, chain: [] }];
  for (let level = depth; level <= HELPER_DEPTH_LIMIT && frontier.length > 0; level++) {
    const step = expandFrontier(frontier, masked, seen);
    if (step.found) return step.found;
    frontier = step.next;
  }
  return null;
}
