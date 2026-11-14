#!/usr/bin/env node
/**
 * assertions-gate.mjs — the lexical assertion floor on changed test files
 * (#648, gates.md row "assertions").
 *
 * A `test()`/`it()` block added or modified by the branch's diff whose body
 * contains no assertion is the one failure class every other gate passes:
 * the census pins refuse a missing file and a missing reference, and a block
 * that only calls a helper is green. This gate refuses exactly that, lexically
 * — the mechanical floor under the reviewer's judgement, never a replacement
 * for it.
 *
 * Scope: files ending in `.test.mjs` (the globs the repo's suites own) that
 * the diff `git diff -U0 --no-color -M <base>..<head>` touches; a block is in
 * scope when its line range intersects a hunk's added range `[c, c+d)`, and a
 * deletion-only hunk (`d == 0`) scopes the block enclosing the anchor line `c`
 * — deleting a block's only assertion adds no line, so a scope built on added
 * lines alone would pass exactly the regression this gate refuses. A pure
 * rename (`-M` reports it with no content hunks) is out of scope by decision:
 * the floor judges changes to assertions, and a pure rename changes none. A
 * pre-existing assertion-free block the diff does not touch is out of scope —
 * no baseline file, no grandfather list.
 *
 * Rule: a block passes when its body carries a direct assertion token
 * (`assert`-family calls, `expect(`, the node:test context's `t.assert`), or
 * when a call in it resolves to a same-file function whose own body (bounded
 * depth, cycle-guarded) carries one, or when an unresolved helper is covered
 * by a vetted entry (.github/scripts/assertions-vetted.json — hash-pinned,
 * the scanner re-checks the target), or when the block's normalized body hash
 * carries an allowlist entry (.github/scripts/assertions-allowlist.json —
 * sha256 + because, the comment-gate precedent). A no-op helper satisfies
 * nothing: a name pattern would be a bypass. Unparsable input fails loudly.
 *
 * Interface (verify-local's step `assertions` is the only caller):
 *   node .github/scripts/assertions-gate.mjs --base <ref> [--head <ref>]
 *   exit 0 — clean; 1 — at least one flagged (or unparsable) block, named by
 *   file, line and title with the rule that would have satisfied it;
 *   2 — the scan could not run (usage, git error, unparsable diff).
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const VETTED_PATH = ".github/scripts/assertions-vetted.json";
const ALLOWLIST_PATH = ".github/scripts/assertions-allowlist.json";
const HELPER_DEPTH_LIMIT = 12;

export class UnparsableError extends Error {
  constructor(message, line) {
    super(message);
    this.line = line;
  }
}

const normText = (s) => s.replace(/\s+/g, " ").trim();
const sha256Hex = (s) => createHash("sha256").update(s, "utf8").digest("hex");

const JS_REGEX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
  "throw", "case", "do", "else", "yield", "await",
]);
const JS_BLOCKED_TAIL = /[0)\]'"`}.]/;
const regexAllowedAfter = (prevSig, prevWord, prevSig2) => {
  if (prevSig === "" || prevSig === "word" || prevSig === "regex") return false;
  if (prevSig === "`" || prevSig === '"' || prevSig === "'") return false;
  if ((prevSig === "+" || prevSig === "-") && prevSig2 === prevSig) return false;
  if (JS_REGEX_KEYWORDS.has(prevWord)) return true;
  if (prevSig === "word") return false;
  return !JS_BLOCKED_TAIL.test(prevSig);
};

/**
 * Same-length mask of everything that is not code: line/block comments
 * (JSDoc included), strings, template literals (with ${} recursion) and
 * regex literals. Masked characters become spaces; newlines survive, so
 * every offset and line number in the masked text is the original's.
 */
/**
 * Same-length mask of everything that is not code: line/block comments
 * (JSDoc included), strings, template literals (with ${} recursion) and
 * regex literals. Masked characters become spaces; newlines survive, so
 * every offset and line number in the masked text is the original's.
 */
function lineOfIdx(text, idx) {
  let line = 1;
  for (let k = 0; k < idx && k < text.length; k++) if (text[k] === "\n") line++;
  return line;
}

const failAt = (text, why, idx) => {
  throw new UnparsableError(why, lineOfIdx(text, idx));
};

function scanString(text, from, quote, fail) {
  const n = text.length;
  let k = from + 1;
  while (k < n) {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === quote) return k + 1;
    if (text[k] === "\n") fail(`unterminated ${quote === '"' ? "double" : "single"}-quoted string`, k);
    k++;
  }
  fail("unterminated string at end of file", from);
}

function scanRegexBody(text, from) {
  const n = text.length;
  let inClass = false;
  let k = from + 1;
  while (k < n && text[k] !== "\n") {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === "[") inClass = true;
    else if (text[k] === "]") inClass = false;
    else if (text[k] === "/" && !inClass) {
      let j = k + 1;
      while (j < n && /[a-z]/.test(text[j])) j++;
      return j;
    }
    k++;
  }
  return -1;
}

function scanTemplate(text, from, fail) {
  const n = text.length;
  let k = from + 1;
  while (k < n) {
    if (text[k] === "\\") { k += 2; continue; }
    if (text[k] === "`") return k + 1;
    if (text[k] === "$" && text[k + 1] === "{") {
      k = scanBraces(text, k + 2, fail);
      continue;
    }
    k++;
  }
  fail("unterminated template literal at end of file", from);
}

function skipComment(text, k, fail) {
  if (text[k + 1] === "/") {
    const end = text.indexOf("\n", k) < 0 ? text.length : text.indexOf("\n", k);
    return end;
  }
  const j = text.indexOf("*/", k + 2);
  if (j < 0) fail("unterminated block comment", k);
  return j + 2;
}

function scanWord(text, k, state) {
  let j = k;
  while (j < text.length && /[A-Za-z0-9_$]/.test(text[j])) j++;
  state.word = text.slice(k, j);
  return j;
}

function tryRegex(text, k, state) {
  if (!regexAllowedAfter(state.sig, state.word, state.sig2)) return -1;
  return scanRegexBody(text, k);
}

const JS_WORDCHAR = /[A-Za-z0-9_$]/;
const JS_WS = /\s/;
const JS_QUOTES = new Set(["`", '"', "'"]);

function scanBraces(text, from, fail) {
  const state = { sig: "", sig2: "", word: "", depth: 1 };
  let k = from;
  while (k < text.length && state.depth > 0) k = stepLexer(text, k, state, fail);
  if (state.depth > 0) fail("unterminated ${…} interpolation at end of file", from);
  return k;
}

function stepLexer(text, k, state, fail) {
  const c = text[k];
  if (c === "/" && (text[k + 1] === "/" || text[k + 1] === "*")) {
    const end = skipComment(text, k, fail);
    state.sig = "";
    state.sig2 = "";
    state.word = "";
    return end;
  }
  if (JS_QUOTES.has(c)) {
    const end = c === "`" ? scanTemplate(text, k, fail) : scanString(text, k, c, fail);
    state.sig = c;
    state.sig2 = "";
    state.word = "";
    return end;
  }
  if (c === "/") {
    const end = tryRegex(text, k, state);
    if (end > 0) {
      state.sig = "regex";
      state.sig2 = "";
      state.word = "";
      return end;
    }
  }
  if (JS_WORDCHAR.test(c)) {
    const end = scanWord(text, k, state);
    state.sig = "word";
    state.sig2 = "";
    return end;
  }
  if (c === "{") { state.depth++; state.sig = c; state.sig2 = ""; state.word = ""; return k + 1; }
  if (c === "}") { state.depth--; state.sig = c; state.sig2 = ""; state.word = ""; return k + 1; }
  if (!JS_WS.test(c)) { state.sig2 = state.sig; state.sig = c; state.word = ""; }
  return k + 1;
}

function maskSpan(text, out, from, kind) {
  const fail = (why, idx) => failAt(text, why, idx);
  let end;
  if (kind === '"' || kind === "'") end = scanString(text, from, kind, fail);
  else if (kind === "`") end = scanTemplate(text, from, fail);
  else end = scanRegexBody(text, from);
  if (end < 0) return from + 1;
  for (let k = from; k < end; k++) if (out[k] !== "\n") out[k] = " ";
  return end;
}

export function maskJs(text) {
  const out = text.split("");
  const n = text.length;
  let prevSig = "";
  let prevSig2 = "";
  let prevWord = "";
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i) < 0 ? n : text.indexOf("\n", i);
      for (let k = i; k < end; k++) if (out[k] !== "\n") out[k] = " ";
      i = end;
      prevSig = "";
      prevSig2 = "";
      prevWord = "";
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const j = text.indexOf("*/", i + 2);
      if (j < 0) failAt(text, "unterminated block comment", i);
      for (let k = i; k < j + 2; k++) if (out[k] !== "\n") out[k] = " ";
      i = j + 2;
      prevSig = "";
      prevSig2 = "";
      prevWord = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      i = maskSpan(text, out, i, c);
      prevSig = c;
      prevSig2 = "";
      prevWord = "";
      continue;
    }
    if (c === "/" && regexAllowedAfter(prevSig, prevWord, prevSig2)) {
      const j = scanRegexBody(text, i);
      if (j > 0) {
        for (let k = i; k < j; k++) if (out[k] !== "\n") out[k] = " ";
        i = j;
        prevSig = "regex";
        prevSig2 = "";
        prevWord = "";
        continue;
      }
    }
    if (/[A-Za-z0-9_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++;
      prevWord = text.slice(i, j);
      prevSig2 = "";
      prevSig = "word";
      i = j;
      continue;
    }
    if (!/\s/.test(c)) { prevSig2 = prevSig; prevSig = c; prevWord = ""; }
    i++;
  }
  return out.join("");
}

const BLOCK_START_RE = /(^|\n)([ \t]*)(await[ \t]+)?(test|it)\(/g;
const RE_ASSERT = /(?<![\w$.])assert(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\(/;
const RE_EXPECT = /(?<![\w$.])expect\s*\(/;
const RE_TASSERT = /(?<![\w$.])t\s*\.\s*assert/;
const RE_CALL = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g;
const NON_HELPER = new Set([
  "test", "it", "assert", "expect", "t", "if", "for", "while", "switch",
  "catch", "function", "return", "new", "typeof", "await", "yield", "do",
  "else", "throw", "in", "of", "delete", "void", "case", "with", "class",
]);

const lineOf = (text, idx) => 1 + (text.slice(0, idx).match(/\n/g)?.length ?? 0);

function matchForward(text, from, open, close) {
  let depth = 0;
  for (let k = from; k < text.length; k++) {
    if (text[k] === open) depth++;
    else if (text[k] === close) {
      depth--;
      if (depth === 0) return k;
    }
  }
  return -1;
}

export function assertBalanced(masked) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  for (let k = 0; k < masked.length; k++) {
    const c = masked[k];
    if (pairs[c]) stack.push({ c, k });
    else if (c === ")" || c === "]" || c === "}") {
      const top = stack.pop();
      if (!top || pairs[top.c] !== c) throw new UnparsableError(`unbalanced ${c}`, lineOf(masked, k));
    }
  }
  if (stack.length > 0) {
    throw new UnparsableError(`unclosed ${stack[stack.length - 1].c}`, lineOf(masked, stack[stack.length - 1].k));
  }
}

/**
 * The `test()`/`it()` blocks of a masked file: statement-start calls, each
 * spanning from the keyword to the call's closing paren. The mask guarantees
 * every paren in the walk is code, so balance is decidable.
 */
export function extractBlocks(masked, original) {
  const blocks = [];
  for (const m of masked.matchAll(BLOCK_START_RE)) {
    const startIdx = m.index + m[1].length + m[2].length + (m[3]?.length ?? 0);
    const openParen = startIdx + m[4].length;
    const endParen = matchForward(masked, openParen, "(", ")");
    if (endParen < 0) throw new UnparsableError("unbalanced test()/it() call — no closing paren", lineOf(masked, startIdx));
    blocks.push({
      startIdx,
      endIdx: endParen + 1,
      startLine: lineOf(masked, startIdx),
      endLine: lineOf(masked, endParen),
      title: blockTitle(original, startIdx, openParen),
    });
  }
  return blocks;
}

function blockTitle(original, startIdx, openParen) {
  let k = openParen + 1;
  while (k < original.length && /\s/.test(original[k])) k++;
  const q = original[k];
  if (q === '"' || q === "'" || q === "`") {
    let j = k + 1;
    while (j < original.length) {
      if (original[j] === "\\") { j += 2; continue; }
      if (original[j] === q) break;
      j++;
    }
    if (j < original.length) return original.slice(k + 1, j).replace(/\s+/g, " ").slice(0, 120);
  }
  const lineEnd = original.indexOf("\n", startIdx) < 0 ? original.length : original.indexOf("\n", startIdx);
  return normText(original.slice(startIdx, lineEnd)).slice(0, 120);
}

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

function resolveDeclaration(name, masked) {
  const fnRe = new RegExp(`(?<![\\w$.])(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const fn = fnRe.exec(masked);
  if (fn) {
    const openParen = fn.index + fn[0].length - 1;
    const closeParen = matchForward(masked, openParen, "(", ")");
    if (closeParen < 0) return null;
    const bodyOpen = masked.indexOf("{", closeParen + 1);
    if (bodyOpen < 0) return null;
    const bodyClose = matchForward(masked, bodyOpen, "{", "}");
    if (bodyClose < 0) return null;
    return { bodyStart: bodyOpen + 1, bodyEnd: bodyClose, declStart: fn.index };
  }
  const arrowRe = new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>`);
  const arrow = arrowRe.exec(masked);
  if (arrow) {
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
  return null;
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

export function parseHunks(diffText) {
  const files = new Map();
  let current = null;
  for (const line of diffText.split("\n")) {
    const gitLine = line.match(/^diff --git (?:"a\/(.+)"|a\/(.+)) (?:"b\/(.+)"|b\/(.+))$/);
    if (gitLine) {
      const newPath = gitLine[3] ?? gitLine[4];
      current = { path: newPath, hunks: [], deleted: false };
      files.set(newPath, current);
      continue;
    }
    if (current && line.startsWith("+++ ")) {
      if (line === "+++ /dev/null") current.deleted = true;
      continue;
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (hunk) {
      if (!current) throw new Error(`hunk header outside a diff --git section: ${line}`);
      current.hunks.push({ c: Number(hunk[1]), d: hunk[2] === undefined ? 1 : Number(hunk[2]) });
      continue;
    }
    if (/^@@ /.test(line)) throw new Error(`unparsable hunk header: ${line}`);
  }
  return files;
}

export function blockInScope(block, hunks) {
  return hunks.some(({ c, d }) => {
    if (d === 0) return block.startLine <= c && c <= block.endLine;
    return block.startLine <= c + d - 1 && c <= block.endLine;
  });
}

function loadTable(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`cannot read ${path}: ${e.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${e.message}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${path} must hold a JSON array of entries`);
  return parsed;
}

function requireFields(entries, path, fields) {
  for (const entry of entries) {
    const missing = fields.find((field) => typeof entry[field] !== "string" || !entry[field]);
    if (missing) {
      throw new Error(`${path}: every entry needs a string ${missing}${missing === "because" ? " — an exemption is named, never silent" : ""}`);
    }
  }
  return entries;
}

function readHeadFile(head, path) {
  const r = spawnSync("git", ["show", `${head}:${path}`], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git show ${head}:${path} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

function vettedVerifies(entry) {
  const content = readHeadFile("HEAD", entry.file);
  if (sha256Hex(content) !== entry.sha256) {
    return { ok: false, why: `vetted helper ${entry.name}: ${entry.file}'s content changed since vetting (sha256 mismatch) — re-vet the entry in ${VETTED_PATH} or drop it` };
  }
  const masked = maskJs(content);
  const decl = resolveDeclaration(entry.name, masked);
  if (!decl) {
    return { ok: false, why: `vetted helper ${entry.name}: ${entry.file} does not define it as a resolvable function — re-vet the entry in ${VETTED_PATH}` };
  }
  const body = masked.slice(decl.bodyStart, decl.bodyEnd);
  if (hasAssertionToken(body) || helperAsserts(helperCallsIn(body), masked, 1, new Set([decl.declStart]))) {
    return { ok: true, why: `${entry.name} → vetted ${entry.file} asserts` };
  }
  return { ok: false, why: `vetted helper ${entry.name}: no assertion token in its body in ${entry.file} — re-vet the entry in ${VETTED_PATH} or fix the helper` };
}

function classifyBlock(block, fileText, masked, vetted, allowlist) {
  const span = masked.slice(block.startIdx, block.endIdx);
  if (hasAssertionToken(span)) return { verdict: "direct" };
  const chain = helperAsserts(helperCallsIn(span), masked, 0, new Set());
  if (chain) return { verdict: "helper", chain };
  const calls = helperCallsIn(span);
  let vettedWhy = null;
  for (const name of calls) {
    const entry = vetted.find((v) => v.name === name);
    if (!entry) continue;
    const v = vettedVerifies(entry);
    if (v.ok) return { verdict: "vetted", why: v.why };
    if (!vettedWhy) vettedWhy = v.why;
  }
  if (vettedWhy) return { verdict: "flagged", reason: vettedWhy };
  const hash = sha256Hex(normText(fileText.slice(block.startIdx, block.endIdx)));
  if (allowlist.some((a) => a.hash === hash)) return { verdict: "allowlist" };
  return {
    verdict: "flagged",
    reason: `no assertion token in the block${calls.length ? `; its call(s) ${calls.join(", ")} resolve to no assertion in this file` : ""}`,
  };
}

function gitOrDie(args) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

export function run({ base, head = "HEAD", out = process.stdout }) {
  gitOrDie(["rev-parse", "--verify", `${base}^{commit}`]);
  const headSha = gitOrDie(["rev-parse", "--verify", `${head}^{commit}`]).trim();
  const diffText = gitOrDie(["diff", "-U0", "--no-color", "-M", `${base}..${head}`]);
  const files = parseHunks(diffText);
  const testFiles = [...files.values()].filter((f) => f.path.endsWith(".test.mjs") && f.hunks.length > 0 && !f.deleted);
  const vetted = requireFields(loadTable(VETTED_PATH), VETTED_PATH, ["file", "name", "sha256", "because"]);
  const allowlist = requireFields(loadTable(ALLOWLIST_PATH), ALLOWLIST_PATH, ["hash", "because"]);
  let scanned = 0;
  const flagged = [];
  const unparsable = [];
  for (const file of testFiles) {
    const fileText = readHeadFile(headSha, file.path);
    const masked = maskJs(fileText);
    let blocks;
    try {
      assertBalanced(masked);
      blocks = extractBlocks(masked, fileText);
    } catch (e) {
      if (e instanceof UnparsableError) {
        unparsable.push({ file: file.path, line: e.line, why: e.message });
        continue;
      }
      throw e;
    }
    const inScope = blocks.filter((b) => blockInScope(b, file.hunks));
    scanned += inScope.length;
    for (const block of inScope) {
      const v = classifyBlock(block, fileText, masked, vetted, allowlist);
      if (v.verdict === "flagged") flagged.push({ file: file.path, line: block.startLine, title: block.title, reason: v.reason });
    }
  }
  for (const u of unparsable) {
    out.write(`assertions: UNPARSABLE ${u.file}:${u.line} — ${u.why}\n`);
  }
  for (const f of flagged) {
    out.write(`assertions: REFUSED ${f.file}:${f.line} — "${f.title}"\n`);
    out.write(`  ${f.reason}\n`);
    out.write(`  satisfy the floor with an assertion call (assert.ok(…)/expect(…)/t.assert), a same-file helper whose body asserts, a vetted-helper entry (${VETTED_PATH}), or an allowlist entry (${ALLOWLIST_PATH})\n`);
  }
  if (unparsable.length > 0 || flagged.length > 0) {
    out.write(`assertions: ${flagged.length} flagged block(s), ${unparsable.length} unparsable file(s)\n`);
    return 1;
  }
  out.write(`assertions: ${scanned} in-scope block(s) across ${testFiles.length} changed test file(s), no flagged block\n`);
  return 0;
}

function usage() {
  process.stderr.write("usage: node .github/scripts/assertions-gate.mjs --base <ref> [--head <ref>]\n");
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  let base = null;
  let head = "HEAD";
  for (let k = 0; k < args.length; k++) {
    if (args[k] === "--base" && args[k + 1]) { base = args[++k]; continue; }
    if (args[k] === "--head" && args[k + 1]) { head = args[++k]; continue; }
    usage();
    process.exit(2);
  }
  if (!base) {
    usage();
    process.exit(2);
  }
  try {
    process.exit(run({ base, head }));
  } catch (e) {
    process.stderr.write(`assertions: the scan could not run — ${e.message}\n`);
    process.exit(2);
  }
}
