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
  return RE_ASSERT.test(maskedSpan) || RE_EXPECT.test(maskedSpan) || RE_TASSERT.test(maskedSpan);
}

export function helperCallsIn(maskedSpan) {
  const names = [];
  for (const m of maskedSpan.matchAll(RE_CALL)) {
    if (!NON_HELPER.has(m[1]) && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

function functionDeclAt(name, masked) {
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
  return functionDeclAt(name, masked) ?? arrowDeclAt(name, masked);
}

/**
 * Whether any call reachable from `names` carries an assertion token in its
 * own body — same-file resolution, bounded depth, cycle-guarded. Returns the
 * chain that proved it, or null.
 */
export function helperAsserts(names, masked, depth = 0, visited = new Set()) {
  if (depth > HELPER_DEPTH_LIMIT) return null;
  for (const name of names) {
    const decl = resolveDeclaration(name, masked);
    if (!decl || visited.has(decl.declStart)) continue;
    const seen = new Set(visited);
    seen.add(decl.declStart);
    const body = masked.slice(decl.bodyStart, decl.bodyEnd);
    if (hasAssertionToken(body)) return [name];
    const inner = helperAsserts(helperCallsIn(body), masked, depth + 1, seen);
    if (inner) return [name, ...inner];
  }
  return null;
}
