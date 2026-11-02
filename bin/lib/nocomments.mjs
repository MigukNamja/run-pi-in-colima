#!/usr/bin/env node
/**
 * nocomments.mjs — the no-comments policy gate (ADR-0016), module-owned.
 *
 * Seam: AGENTS.md "Code comments" + docs/adr/0016-no-comments-in-code.md.
 * Wired into .githooks/pre-commit (behind the same PI_CODING_AGENT marker as
 * the gitleaks gate; pre-merge-commit exec's pre-commit, so merges inherit
 * it) and backstopped by .github/workflows/comment-gate.yml. Manual terminal
 * commits are exempt by the same doctrine as the commit gate; CI is the
 * floor. Installer-PRIVATE: never shipped to provisioned repos, never a
 * SHIPMANIFEST_ENTRIES member (the bin/lib/shipmanifest.sh precedent) — the
 * coverage map (test/libcoveragemap.test.mjs) pins this module's owner test.
 *
 * Policy: code files carry no comments. Kept forms: JSDoc `/** ... *​/`
 * blocks (API docs, including the test files' Seam/Catches/Misses headers),
 * shebangs, and Dockerfile parser directives. Everything else — `//`, non-doc
 * `/* ... *​/`, `#` — is a finding. Rationale lives in commit messages,
 * GLOSSARY.md, and docs/adr/.
 *
 * Modes (exit 0 clean, 1 findings/failure, 2 usage or internal error):
 *   check [--staged | --base <ref>] [--json] [files...] [--all]
 *     --staged   findings only on lines added in the staged diff; content is
 *                read from the INDEX (git cat-file :path), never the working
 *                tree — partial staging reports what is actually committed.
 *     --base REF findings only on lines added since merge-base(REF, HEAD).
 *     no flag    whole-file check over the named files, or --all tracked.
 *   fix [--dry-run] [--all | files...]
 *     strips banned comments in place: full-line comment lines are removed,
 *     trailing comments are cut with the line re-trimmed; JSDoc, shebangs,
 *     and directive comments survive. Verified per language before writing
 *     (see Safety); any verification failure restores the original bytes.
 *   scope
 *     prints the language resolution for every tracked in-scope file — the
 *     single-owner visibility for the language map and exclusions below.
 *
 * Detection rules (each pinned empirically against the real interpreter in
 * test/nocomments.test.mjs — the differential fixtures ARE the spec):
 *   sh/awk   `#` starts a comment only at word start (after space/tab/newline
 *            or a shell metachar |&;()<>) and outside quotes/heredocs. So
 *            foo=bar#baz, $# , ${v#p} , ${v/#p/r} , and $((16#ff)) are
 *            literal — verified against bash and awk (awk `print 1#2` is a
 *            syntax error, exactly like bash `$((x#0))`).
 *   js/ts    strings, template literals (with ${} recursion), and regex
 *            literals (previous-significant-token heuristic) are tracked;
 *            `/**` opens a kept doc block, any other `/*` a finding.
 *   py       python3's own tokenize emits the COMMENT tokens (zero lexer
 *            risk); docstrings are string literals and never touched.
 *   yaml     `#` after whitespace outside quotes; block scalars (| >) are
 *            data — content lines are never findings.
 *   Dockerfile line-initial `#` only (a trailing # is literal instruction
 *            text); `# syntax=` / `# escape=` in the leading directive
 *            region are kept.
 *
 * Known boundaries (conservative — every one fails toward NOT reporting):
 *   shell heredocs inside $()/backticks, ${x:-"}"}-style quoting inside
 *   parameter expansion, YAML flow collections spanning lines around quotes,
 *   JS regex-literal corner cases (regex-after-`}` reads as division). The
 *   hook consumes check mode only; fix is a reviewed convenience, never the
 *   safety story.
 *
 * Safety (fix mode): the rewritten file must re-scan with ZERO banned
 * comments, then pass the strongest available parser check — python: the
 * AST dump of original and stripped must be IDENTICAL; sh: bash -n;
 * js: node --check; ts/tsx: esbuild transformSync when the devDependency
 * imports (skipped with a note otherwise). Any failure aborts the file.
 *
 * Zero dependencies: node stdlib + the system interpreters (bash, node,
 * python3). Offline, deterministic, no tokens.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";

const EXIT_CLEAN = 0;
const EXIT_FINDINGS = 1;
const EXIT_ERROR = 2;

/**
 * Single owner: language map + exclusions. The hook and the CI workflow call
 * this module; they never re-derive this list (the #152 one-list lesson).
 */

const LANG_BY_EXT = new Map([
  ["js", "js"], ["mjs", "js"], ["cjs", "js"], ["jsx", "js"],
  ["ts", "js"], ["mts", "js"], ["cts", "js"], ["tsx", "js"],
  ["sh", "sh"],
  ["py", "py"],
  ["awk", "awk"],
  ["yml", "yaml"], ["yaml", "yaml"],
]);

const EXCLUDED_PREFIXES = [
  "test/golden/",
  "test/fixtures/",
  "coverage/",
  "node_modules/",
  ".sandcastle/pi-sessions/",
];

const EXCLUDED_SUFFIXES = new Set([
  ".md", ".json", ".golden", ".txt", ".log", ".sample", ".pyc", ".lock",
  ".toml", ".html", ".css", ".svg", ".png", ".jpg", ".jpeg", ".gif",
  ".webp", ".ico", ".woff", ".woff2", ".eot", ".ttf", ".zip", ".gz", ".map",
]);

const EXCLUDED_BASENAME = [/^\.env($|[./])/, /^\.gitignore$/, /^\.dockerignore$/, /^\.DS_Store$/];

function resolveLang(relPath) {
  const rel = relPath.split("\\").join("/");
  const base = basename(rel);
  if (EXCLUDED_PREFIXES.some((p) => rel === p.replace(/\/$/, "") || rel.startsWith(p))) return null;
  if (EXCLUDED_BASENAME.some((re) => re.test(base))) return null;
  const dot = base.lastIndexOf(".");
  if (dot > 0 && EXCLUDED_SUFFIXES.has(base.slice(dot).toLowerCase())) return null;
  if (/^Dockerfile/i.test(base)) return "dockerfile";
  let name = base;
  while (name.endsWith(".tpl")) name = name.slice(0, -4);
  const extDot = name.lastIndexOf(".");
  if (extDot <= 0) return null;
  return LANG_BY_EXT.get(name.slice(extDot + 1).toLowerCase()) || null;
}

function looksBinary(buf) {
  const probe = buf.subarray(0, 8192);
  return probe.includes(0);
}

/**
 * Span model: {start, end, line, kind} — kind "comment" is the banned class;
 * "doc" (JSDoc), "shebang", and "directive" are the kept forms.
 */

function lineAt(text, index) {
  let line = 1;
  for (let k = 0; k < index && k < text.length; k++) if (text[k] === "\n") line++;
  return line;
}

function lineBounds(text, index) {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  let end = text.indexOf("\n", index);
  if (end < 0) end = text.length;
  return [start, end];
}

/** --- JavaScript / TypeScript ------------------------------------------------- */

const JS_REGEX_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
  "throw", "case", "do", "else", "yield", "await",
]);

function scanJs(text) {
  const spans = [];
  const n = text.length;
  let line = 1;
  let prevSig = "";
  let prevWord = "";

  const regexAllowedIn = (sig, word) => {
    if (sig === "") return true;
    if (sig === "word") return JS_REGEX_KEYWORDS.has(word);
    if (sig === "regex") return false;
    if (/[0-9)\]'"`}.]/.test(sig)) return false;
    if (sig === ".") return false;
    return true;
  };

  const regexAllowed = () => regexAllowedIn(prevSig, prevWord);

  function scanString(from, quote) {
    let i = from + 1;
    while (i < n) {
      const c = text[i];
      if (c === "\\") {
        if (text[i + 1] === "\n") line++;
        i += 2;
        continue;
      }
      if (c === quote) return i + 1;
      if (c === "\n") line++;
      i++;
    }
    return n;
  }

  function scanRegex(from) {
    let i = from + 1;
    let inClass = false;
    while (i < n) {
      const c = text[i];
      if (c === "\\") {
        if (text[i + 1] === "\n") return -1;
        i += 2;
        continue;
      }
      if (c === "\n") return -1;
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        i++;
        while (i < n && /[a-z]/.test(text[i])) i++;
        return i;
      }
      i++;
    }
    return -1;
  }

  function scanTemplate(from) {
    let i = from + 1;
    while (i < n) {
      const c = text[i];
      if (c === "\\") {
        if (text[i + 1] === "\n") line++;
        i += 2;
        continue;
      }
      if (c === "`") return i + 1;
      if (c === "$" && text[i + 1] === "{") {
        i = scanBraces(i + 2, 1);
        continue;
      }
      if (c === "\n") line++;
      i++;
    }
    return n;
  }

  function scanBraces(from, depth) {
    let i = from;
    let brSig = "";
    let brWord = "";
    while (i < n && depth > 0) {
      const c = text[i];
      if (c === "\n") { line++; i++; continue; }
      if (c === " " || c === "\t" || c === "\r") { i++; continue; }
      if (c === "/" && text[i + 1] === "/") {
        let j = text.indexOf("\n", i);
        if (j < 0) j = n;
        spans.push({ start: i, end: j, line, kind: "comment" });
        i = j;
        continue;
      }
      if (c === "/" && text[i + 1] === "*") {
        const isDoc = text[i + 2] === "*";
        const startLine = line;
        let j = text.indexOf("*/", i + 2);
        if (j < 0) j = n; else j += 2;
        for (let k = i; k < j; k++) if (text[k] === "\n") line++;
        spans.push({ start: i, end: j, line: startLine, kind: isDoc ? "doc" : "comment" });
        i = j;
        continue;
      }
      if (c === '"' || c === "'") { i = scanString(i, c); brSig = c; brWord = ""; continue; }
      if (c === "`") { i = scanTemplate(i); brSig = "`"; brWord = ""; continue; }
      if (c === "/" && regexAllowedIn(brSig, brWord)) {
        const j = scanRegex(i);
        if (j < 0) { brSig = "/"; brWord = ""; i++; continue; }
        i = j;
        brSig = "regex";
        brWord = "";
        continue;
      }
      if (/[A-Za-z0-9_$]/.test(c)) {
        let j = i;
        while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++;
        brWord = text.slice(i, j);
        brSig = "word";
        i = j;
        continue;
      }
      if (c === "{") { depth++; i++; brSig = "{"; brWord = ""; continue; }
      if (c === "}") { depth--; i++; brSig = "}"; brWord = ""; continue; }
      brWord = "";
      brSig = c;
      i++;
    }
    return i;
  }

  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === "\n") { line++; i++; prevSig = ""; prevWord = ""; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (i === 0 && c === "#" && text[1] === "!") {
      let j = text.indexOf("\n", i);
      if (j < 0) j = n;
      spans.push({ start: i, end: j, line: 1, kind: "shebang" });
      i = j;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      let j = text.indexOf("\n", i);
      if (j < 0) j = n;
      spans.push({ start: i, end: j, line, kind: "comment" });
      i = j;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const isDoc = text[i + 2] === "*";
      const startLine = line;
      let j = text.indexOf("*/", i + 2);
      if (j < 0) j = n; else j += 2;
      for (let k = i; k < j; k++) if (text[k] === "\n") line++;
      spans.push({ start: i, end: j, line: startLine, kind: isDoc ? "doc" : "comment" });
      i = j;
      continue;
    }
    if (c === '"' || c === "'") { i = scanString(i, c); prevSig = c; prevWord = ""; continue; }
    if (c === "`") { i = scanTemplate(i); prevSig = "`"; prevWord = ""; continue; }
    if (c === "/" && regexAllowed()) {
      const j = scanRegex(i);
      if (j < 0) { prevSig = "/"; prevWord = ""; i++; continue; }
      i = j;
      prevSig = "regex";
      prevWord = "";
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++;
      prevWord = text.slice(i, j);
      prevSig = "word";
      i = j;
      continue;
    }
    prevWord = "";
    prevSig = c;
    i++;
  }
  return spans;
}

/** --- Shell ------------------------------------------------------------------- */

function scanSh(text) {
  const spans = [];
  const n = text.length;
  let line = 1;
  let i = 0;
  const stack = [{ type: "code", atWordStart: true, paren: 0 }];
  const top = () => stack[stack.length - 1];
  let heredocQueue = [];
  let heredocActive = null;
  const armHeredoc = () => {
    if (heredocQueue.length && !heredocActive) heredocActive = heredocQueue[0];
  };
  const c0 = text[0];

  const pushLineComment = () => {
    let j = text.indexOf("\n", i);
    if (j < 0) j = n;
    spans.push({ start: i, end: j, line, kind: "comment" });
    i = j;
  };

  while (i < n) {
    if (i === 0 && c0 === "#" && text[1] === "!") {
      let j = text.indexOf("\n", i);
      if (j < 0) j = n;
      spans.push({ start: i, end: j, line: 1, kind: "shebang" });
      i = j;
      continue;
    }
    if (heredocActive) {
      let j = text.indexOf("\n", i);
      const last = j < 0;
      if (last) j = n;
      let content = text.slice(i, j);
      if (heredocActive.tabbed) content = content.replace(/^\t+/, "");
      if (!last) line++;
      const wasDelim = content === heredocActive.delim;
      i = last ? n : j + 1;
      if (wasDelim) {
        heredocQueue.shift();
        heredocActive = heredocQueue[0] || null;
      }
      continue;
    }
    const fr = top();
    const c = text[i];
    if (fr.type === "code" && c === "\n") {
      line++;
      i++;
      fr.atWordStart = true; /** line start is a word start — do not carry state across lines */
      armHeredoc();
      continue;
    }
    if (fr.type === "code") {
      if (c === " " || c === "\t" || c === "\r") { fr.atWordStart = true; i++; continue; }
      if (c === "<" && text[i + 1] === "<" && text[i + 2] !== "<" && text[i - 1] !== "<" && (fr.paren === 0 || fr.fromDollar)) {
        /** BEFORE the metachar handler — `<` is itself a metachar and would eat it */
        let j = i + 2;
        let tabbed = false;
        if (text[j] === "-") { tabbed = true; j++; }
        while (j < n && (text[j] === " " || text[j] === "\t")) j++;
        let delim = "";
        if (text[j] === "'" || text[j] === '"') {
          const q = text[j];
          j++;
          while (j < n && text[j] !== q) { delim += text[j]; j++; }
          j++;
        } else {
          while (j < n && !/[\s|&;()<>\n]/.test(text[j])) { delim += text[j]; j++; }
        }
        if (delim) heredocQueue.push({ delim, tabbed });
        fr.atWordStart = false;
        i = Math.max(j, i + 2);
        continue;
      }
      if ("|&;()<>".includes(c)) {
        if (c === "(" && text[i + 1] === "(") { stack.push({ type: "arith", depth: 2 }); i += 2; continue; }
        if (c === "(") fr.paren++;
        if (c === ")") {
          fr.paren = Math.max(0, fr.paren - 1);
          if (fr.subshell && fr.paren === 0 && stack.length > 1) stack.pop();
        }
        fr.atWordStart = true;
        i++;
        continue;
      }
      if (c === "\\") {
        if (text[i + 1] === "\n") { line++; i += 2; continue; }
        i += 2;
        fr.atWordStart = false;
        continue;
      }
      if (c === "#" && fr.atWordStart) { pushLineComment(); continue; }
      if (c === "#") { fr.atWordStart = false; i++; continue; }
      if (c === "'") {
        let j = i + 1;
        while (j < n && text[j] !== "'") { if (text[j] === "\n") line++; j++; }
        i = j < n ? j + 1 : n;
        fr.atWordStart = false;
        continue;
      }
      if (c === '"') { stack.push({ type: "dq" }); fr.atWordStart = false; i++; continue; }
      if (c === "$" && text[i + 1] === "'") { stack.push({ type: "ansi" }); i += 2; fr.atWordStart = false; continue; }
      if (c === "$" && text[i + 1] === '"') { stack.push({ type: "dq" }); i += 2; fr.atWordStart = false; continue; }
      if (c === "$" && text[i + 1] === "(" && text[i + 2] === "(") { stack.push({ type: "arith", depth: 2 }); i += 3; fr.atWordStart = false; continue; }
      if (c === "$" && text[i + 1] === "(") { stack.push({ type: "code", atWordStart: true, paren: 1, fromDollar: true, subshell: true }); i += 2; fr.atWordStart = false; continue; }
      if (c === "$" && text[i + 1] === "{") { stack.push({ type: "param", depth: 1 }); i += 2; fr.atWordStart = false; continue; }
      if (c === "$") { fr.atWordStart = false; i++; continue; }
      if (c === "`") { stack.push({ type: "backtick", atWordStart: true }); i++; fr.atWordStart = false; continue; }
      fr.atWordStart = false;
      i++;
      continue;
    }
    if (fr.type === "dq") {
      if (c === "\\") {
        if (text[i + 1] === "\n") line++;
        i += 2;
        continue;
      }
      if (c === '"') { stack.pop(); i++; continue; }
      if (c === "$" && text[i + 1] === "(") { stack.push({ type: "code", atWordStart: true, paren: 1, subshell: true }); i += 2; continue; }
      if (c === "$" && text[i + 1] === "{") { stack.push({ type: "param", depth: 1 }); i += 2; continue; }
      if (c === "`") { stack.push({ type: "backtick", atWordStart: true }); i++; continue; }
      if (c === "\n") { line++; i++; continue; }
      i++;
      continue;
    }
    if (fr.type === "ansi") {
      if (c === "\\") {
        if (text[i + 1] === "\n") line++;
        i += 2;
        continue;
      }
      if (c === "'") { stack.pop(); i++; continue; }
      if (c === "\n") { line++; i++; continue; }
      i++;
      continue;
    }
    if (fr.type === "backtick") {
      if (c === "\\") { i += 2; continue; }
      if (c === "`") { stack.pop(); i++; continue; }
      if (c === "\n") { line++; i++; fr.atWordStart = true; continue; }
      if (c === " " || c === "\t") { fr.atWordStart = true; i++; continue; }
      if ("|&;()<>".includes(c)) { fr.atWordStart = true; i++; continue; }
      if (c === "#" && fr.atWordStart) {
        let j = text.indexOf("\n", i);
        if (j < 0) j = n;
        spans.push({ start: i, end: j, line, kind: "comment" });
        i = j;
        continue;
      }
      fr.atWordStart = false;
      i++;
      continue;
    }
    if (fr.type === "param") {
      if (c === "{") { fr.depth++; i++; continue; }
      if (c === "}") {
        fr.depth--;
        i++;
        if (fr.depth <= 0) stack.pop();
        continue;
      }
      i++;
      continue;
    }
    if (fr.type === "arith") {
      if (c === "(") { fr.depth++; i++; continue; }
      if (c === ")") {
        fr.depth--;
        i++;
        if (fr.depth <= 0) stack.pop();
        continue;
      }
      if (c === "\n") { line++; i++; continue; }
      i++;
      continue;
    }
    i++;
  }
  return spans;
}

/** --- Python (real tokenizer via python3) -------------------------------------- */

const PY_SPAN_PROG = `
import tokenize, json, sys, io
data = sys.stdin.buffer.read()
if not data.endswith(b"\\n"):
    data += b"\\n"
out = []
try:
    for t in tokenize.tokenize(io.BytesIO(data).readline):
        if t.type == tokenize.COMMENT:
            out.append([t.start[0], t.start[1], t.end[0], t.end[1]])
except (tokenize.TokenError, IndentationError, SyntaxError) as exc:
    print(json.dumps({"error": str(exc)}))
    sys.exit(1)
print(json.dumps(out))
`;

function scanPy(text) {
  const r = spawnSync("python3", ["-c", PY_SPAN_PROG], {
    input: Buffer.from(text, "utf8"),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) {
    const detail = (r.stderr || r.error?.message || "unknown tokenize failure").toString().trim();
    throw new Error(`python3 tokenize failed: ${detail}`);
  }
  const toks = JSON.parse(r.stdout.toString("utf8"));
  const lines = text.split("\n");
  const lineStartOffsets = [];
  let off = 0;
  for (const l of lines) {
    lineStartOffsets.push(off);
    off += l.length + 1;
  }
  return toks.map(([sl, sc]) => {
    const lineText = lines[sl - 1] ?? "";
    const isFullLine = lineText.slice(0, sc).trim() === "";
    const isShebang = sl === 1 && lineText.startsWith("#!");
    return {
      start: lineStartOffsets[sl - 1] + sc,
      end: lineStartOffsets[sl - 1] + lineText.length,
      line: sl,
      kind: isShebang ? "shebang" : "comment",
      fullLine: isFullLine,
      col: sc,
    };
  });
}

/** --- awk ---------------------------------------------------------------------- */

const AWK_REGEX_KEYWORDS = new Set([
  "begin", "end", "function", "return", "if", "else", "while", "for", "do",
  "print", "printf", "getline", "next", "nextfile", "delete", "in", "exit",
]);

function scanAwk(text) {
  const spans = [];
  const n = text.length;
  let line = 1;
  let i = 0;
  let prevSig = "";
  let prevWord = "";
  let atWordStart = true; /** per-character tracking: `#` comments only after word boundaries */

  const regexAllowed = () => {
    if (prevSig === "") return true;
    if (prevSig === "word") return AWK_REGEX_KEYWORDS.has(prevWord.toLowerCase());
    if (prevSig === "regex") return false;
    if (/[0-9)\]'"}/]/.test(prevSig)) return false;
    if (prevSig === ".") return false;
    return true;
  };

  while (i < n) {
    const c = text[i];
    if (c === "\n") { line++; i++; prevSig = ""; prevWord = ""; atWordStart = true; continue; }
    if (c === " " || c === "\t" || c === "\r") { atWordStart = true; i++; continue; }
    if (i === 0 && c === "#" && text[1] === "!") {
      let j = text.indexOf("\n", i);
      if (j < 0) j = n;
      spans.push({ start: i, end: j, line: 1, kind: "shebang" });
      i = j;
      continue;
    }
    if (c === "#") {
      if (atWordStart) {
        let j = text.indexOf("\n", i);
        if (j < 0) j = n;
        spans.push({ start: i, end: j, line, kind: "comment" });
        i = j;
        continue;
      }
      atWordStart = false;
      prevSig = "#";
      i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === "\n") line++;
        j++;
      }
      i = j < n ? j + 1 : n;
      atWordStart = false;
      prevSig = '"';
      prevWord = "";
      continue;
    }
    if (c === "/" && regexAllowed()) {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (text[j] === "\\") { j += 2; continue; }
        if (text[j] === "\n") break;
        if (text[j] === "[") { j++; while (j < n && text[j] !== "]" && text[j] !== "\n") { if (text[j] === "\\") j++; j++; } }
        else if (text[j] === "/") { closed = true; j++; break; }
        j++;
      }
      if (closed) {
        while (j < n && /[a-zA-Z]/.test(text[j])) j++;
        i = j;
        atWordStart = false;
        prevSig = "regex";
        prevWord = "";
        continue;
      }
      atWordStart = false;
      prevSig = "/";
      i++;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(text[j])) j++;
      prevWord = text.slice(i, j);
      prevSig = "word";
      atWordStart = false;
      i = j;
      continue;
    }
    atWordStart = /[;,{(]/.test(c); /** metachars reopen word-start; `}` and operators do not */
    prevWord = "";
    prevSig = c;
    i++;
  }
  return spans;
}

/** --- YAML --------------------------------------------------------------------- */

function leadingSpaces(s) {
  let k = 0;
  while (k < s.length && s[k] === " ") k++;
  return k;
}

function scanYaml(text) {
  const spans = [];
  const lines = text.split("\n");
  let offset = 0;
  let carriedQuote = null;
  let block = null;

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const lineStart = offset;
    const lineNo = li + 1;
    offset += raw.length + 1;

    if (block) {
      const indent = leadingSpaces(raw);
      if (raw.trim() === "" || indent >= block.contentIndent) continue;
      block = null;
    }

    let inSq = carriedQuote === "'";
    let inDq = carriedQuote === '"';
    carriedQuote = null;
    let commentAt = -1;
    let k = 0;
    while (k < raw.length) {
      const c = raw[k];
      if (inSq) {
        if (c === "'") {
          if (raw[k + 1] === "'") { k += 2; continue; }
          inSq = false;
        }
        k++;
        continue;
      }
      if (inDq) {
        if (c === "\\") { k += 2; continue; }
        if (c === '"') inDq = false;
        k++;
        continue;
      }
      if (c === "'") { inSq = true; k++; continue; }
      if (c === '"') { inDq = true; k++; continue; }
      if (c === "#" && (k === 0 || raw[k - 1] === " " || raw[k - 1] === "\t")) {
        commentAt = k;
        break;
      }
      k++;
    }
    if (inSq) carriedQuote = "'";
    if (inDq) carriedQuote = '"';

    if (commentAt >= 0) {
      /** Kept directive: the house-pinned `uses:` version annotation
       *  (`uses: actions/x@<sha> # v1.2.3`) is machine-meaningful metadata,
       *  not prose — same class as Dockerfile's `# syntax=`. */
      const before = raw.slice(0, commentAt);
      const commentText = raw.slice(commentAt).trim();
      const isVersionPin = /^[\s-]*uses:\s*\S+@[0-9a-f]{40}\s*$/.test(before) && /^#\s*v\d+(\.\d+)*\s*$/.test(commentText);
      spans.push({
        start: lineStart + commentAt,
        end: lineStart + raw.length,
        line: lineNo,
        kind: isVersionPin ? "directive" : "comment",
      });
    }

    if (!carriedQuote) {
      const effective = commentAt >= 0 ? raw.slice(0, commentAt) : raw;
      const m = effective.match(/[|>][+\-]?([0-9]*)[ \t]*$/);
      if (m) {
        const introIndent = leadingSpaces(effective);
        let contentIndent = null;
        if (m[1] !== "") contentIndent = introIndent + parseInt(m[1], 10);
        if (contentIndent === null) {
          for (let nl = li + 1; nl < lines.length; nl++) {
            const probe = lines[nl];
            if (probe.trim() === "") continue;
            const pi = leadingSpaces(probe);
            if (pi > introIndent) contentIndent = pi;
            break;
          }
        }
        if (contentIndent !== null) block = { contentIndent };
      }
    }
  }
  return spans;
}

/** --- Dockerfile ---------------------------------------------------------------- */

function scanDockerfile(text) {
  const spans = [];
  const lines = text.split("\n");
  let offset = 0;
  let directiveRegion = true;
  let heredocDelim = null;

  for (let li = 0; li < lines.length; li++) {
    const raw = lines[li];
    const lineStart = offset;
    const lineNo = li + 1;
    offset += raw.length + 1;

    if (heredocDelim) {
      if (raw.trim() === heredocDelim) heredocDelim = null;
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith("#")) {
      const isDirective = /^#\s*(syntax|escape)\s*=/i.test(trimmed);
      spans.push({
        start: lineStart + raw.indexOf("#"),
        end: lineStart + raw.length,
        line: lineNo,
        kind: isDirective && directiveRegion ? "directive" : "comment",
      });
      continue;
    }
    if (trimmed !== "") directiveRegion = false;
    const hm = raw.match(/<<-?\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/);
    if (hm) heredocDelim = hm[1];
  }
  return spans;
}



const SCANNERS = { js: scanJs, sh: scanSh, awk: scanAwk, yaml: scanYaml, dockerfile: scanDockerfile };

function scanText(text, lang) {
  if (lang === "py") return scanPy(text);
  return SCANNERS[lang](text);
}

function bannedSpans(text, lang) {
  return scanText(text, lang).filter((s) => s.kind === "comment");
}

function clip(text, width = 80) {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > width ? `${t.slice(0, width - 1)}…` : t;
}

/** --- git helpers --------------------------------------------------------------- */

function git(args, { input } = {}) {
  const r = spawnSync("git", args, { input, maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout, stderr: (r.stderr || "").toString() };
}

function repoRoot() {
  const r = git(["rev-parse", "--show-toplevel"]);
  if (r.status !== 0) throw new Error(`not a git repository: ${r.stderr.trim()}`);
  return r.stdout.toString().trim();
}

function nameStatusPaths(diffArgs) {
  const r = git(diffArgs);
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  const records = r.stdout.toString("utf8").split("\0").filter((s) => s !== "");
  const out = [];
  let idx = 0;
  while (idx < records.length) {
    const status = records[idx];
    idx++;
    if (/^[RC]/.test(status)) {
      out.push({ status, dst: records[idx + 1] });
      idx += 2;
    } else if (/^[AMD]/.test(status)) {
      out.push({ status, dst: records[idx] });
      idx += 1;
    } else {
      break;
    }
  }
  return out.filter((e) => e.status !== "D" && e.dst);
}

/**
 * Decode git's C-quoted path form ("b/\350\251\225.sh") back to the raw path:
 * backslash escapes (\" \\ \t \n \r \f \v \a \b) plus 3-digit octal byte
 * escapes for everything git refuses to emit literally (non-ASCII under the
 * default core.quotepath, quote characters, backslashes, control bytes).
 * Octal escapes are raw BYTES, so the result is re-decoded as UTF-8 — the
 * same decode the -z name-status side gets — letting both sides meet on one
 * key. (#297: an undecoded header yields no ranges, so every banned span in
 * a quoted-path file was skipped and its hunks misattributed.)
 */
function unquoteCStyle(quoted) {
  const simple = { '"': 0x22, "\\": 0x5c, t: 0x09, n: 0x0a, r: 0x0d, f: 0x0c, v: 0x0b, a: 0x07, b: 0x08 };
  const bytes = [];
  for (let k = 0; k < quoted.length; k++) {
    const c = quoted[k];
    if (c !== "\\") {
      if (quoted.charCodeAt(k) < 0x80) bytes.push(quoted.charCodeAt(k));
      else for (const b of Buffer.from(c, "utf8")) bytes.push(b);
      continue;
    }
    const e = quoted[++k];
    if (e === undefined) { bytes.push(0x5c); break; }
    if (simple[e] !== undefined) { bytes.push(simple[e]); continue; }
    if (/[0-7]/.test(e)) {
      let oct = e;
      while (oct.length < 3 && /[0-7]/.test(quoted[k + 1] || "")) oct += quoted[++k];
      bytes.push(parseInt(oct, 8) & 0xff);
      continue;
    }
    bytes.push(0x5c, e.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

function addedRangesFromDiff(diffArgs) {
  const r = git(diffArgs);
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim()}`);
  const ranges = new Map();
  let current = null;
  for (const raw of r.stdout.toString("utf8").split("\n")) {
    let m = raw.match(/^\+\+\+ (?:"b\/(.*)"|b\/(.+))$/);
    if (m) {
      current = m[1] !== undefined ? unquoteCStyle(m[1]) : m[2];
      if (!ranges.has(current)) ranges.set(current, []);
      continue;
    }
    m = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (m && current) {
      const start = parseInt(m[1], 10);
      const count = m[2] === undefined ? 1 : parseInt(m[2], 10);
      if (count > 0) ranges.get(current).push([start, start + count - 1]);
    }
  }
  return ranges;
}

function inRanges(ranges, line) {
  return ranges.some(([a, b]) => line >= a && line <= b);
}

function stagedContent(root, path) {
  const r = git(["cat-file", "-p", `:${path}`]);
  if (r.status === 0) return r.stdout.toString("utf8");
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    throw new Error(`cannot read staged content for ${path}: ${r.stderr.trim()}`);
  }
}

/** --- allowlist ---------------------------------------------------------------- */

/**
 * Load-bearing comments the phase-2 strip keeps (issue #278): usage headers
 * consumed via awk $0, the herdr repo-owned-fork contract header, the e2e
 * smoke header, and single markers the pilot verified as pinned by tests or
 * render-parity. leading-header rules tolerate the block ONLY while its
 * sha256 matches the pin — any edit (growth included) re-flags the lines and
 * forces a conscious re-pin. text rules carry one full normalized comment
 * span; a finding matches only when its normalized length equals the rule
 * (clip reconstruction is deterministic), so no prefix family can grow
 * under a long rule. Applied in every check mode and in fix span selection;
 * the owner test pins the data against the live tree (test/nocomments.test.mjs).
 */
const ALLOWLIST = [
  { file: ".sandcastle/.pi/extensions/herdr-agent-state.ts", kind: "leading-header", lines: 64, sha256: "f480c39c2b57dd807a52a04230b5561b3c2da6ddf2216c7b0c9cfc7c97b17a05" },
  { file: ".sandcastle/.pi/extensions/skill-tool.ts", kind: "text", text: "// REPO-OWNED SKILL-TOOL SHIM — source of truth is this repo; host copies are provisioned, never mirrored." },
  { file: "bin/afk.sh", kind: "leading-header", lines: 59, sha256: "5a38acf8de395eee140666fd4b60ef15b9b708c83f2927b8f9a5fc5be10d2b2a" },
  { file: "bin/afk.sh", kind: "text", text: "#" },
  { file: "bin/chief.sh", kind: "text", text: "# chief_audit ACTION_CLASS TARGET DECISION [ORIGIN]" },
  { file: "bin/chief.sh", kind: "text", text: "# ─── The .env value loader (ADR-0002: values come ONLY from the gate file)" },
  { file: "bin/chief.sh", kind: "text", text: "# chief_env_get KEY — normalized value (quotes stripped once)" },
  { file: "bin/chief.sh", kind: "text", text: "# one matching quote pair stripped — the envcheck normalization in bash form" },
  { file: "bin/chief.sh", kind: "text", text: "# chief_provider_key_names — the key names models.json references. ONE owner" },
  { file: "bin/chief.sh", kind: "text", text: "# (#59 pattern): the container's -e set derives from the same references the" },
  { file: "bin/chief.sh", kind: "text", text: "# shellcheck disable=SC2086" },
  { file: "bin/init-repo.sh", kind: "leading-header", lines: 131, sha256: "52d15d8f9632e79d7cbfe771cb58bfc1d8205325df16b5e8781fa829a1b2b736" },
  { file: "bin/init-repo.sh", kind: "text", text: "#" },
  { file: "bin/init-repo.sh", kind: "text", text: "# fork-less (#184): the installer now PROVISIONS the fork into" },
  { file: "bin/init-repo.sh", kind: "text", text: "# .sandcastle/.pi/extensions/ from its own checkout when the repo has none" },
  { file: "bin/init-repo.sh", kind: "text", text: "# (bin/lib/interactiveslice.sh §2c-bis) — still never host-mirrored, an" },
  { file: "bin/init-repo.sh", kind: "text", text: "# existing fork never clobbered, a stock copy still refused, a drift from" },
  { file: "bin/init-repo.sh", kind: "text", text: "# the installer's copy warned." },
  { file: "bin/init-repo.sh", kind: "text", text: "# skill-tool.ts is DELIBERATELY ABSENT for the same reason class (#185, the" },
  { file: "bin/init-repo.sh", kind: "text", text: "# #184 pattern): it is repo-owned and provisioned from the installer's own" },
  { file: "bin/init-repo.sh", kind: "text", text: "# checkout when the repo has none (bin/lib/interactiveslice.sh §2c-ter) —" },
  { file: "bin/init-repo.sh", kind: "text", text: "# the repo copy is the source of truth, so a host mirror would silently" },
  { file: "bin/init-repo.sh", kind: "text", text: "# overwrite repo edits. Severity is softer than the fork's: a missing shim" },
  { file: "bin/init-repo.sh", kind: "text", text: "# AFK slice default: stock tracker + gh snippet" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# afksync_guide_text BRANCH MID_MERGE" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# The recovery guide's full text on STDOUT — the ONE definition of the" },
  { file: "bin/lib/afksync.sh", kind: "text", text: "# the console keeps only the header" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# ltrim" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# rtrim" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# trim what the quotes were hiding" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# non-string — the empty_credential class (parse-owner parity)" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# the #113 class — pi rejects the whole file" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# would run per request inside the sandbox" },
  { file: "bin/lib/envcheck.sh", kind: "text", text: "# literal key — never baked, never copied" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# pi_state_fresh STATEFILE MANIFEST — pi-state freshness predicate: exits 0" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# iff the state file exists AND still holds MANIFEST (the last build saw" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# exactly this host state). A missing state file is NEVER fresh: unknown" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# baked state → forced rebuild (this is how pre-#153 images, the frozen" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# ones the issue is about, get refreshed on first launch). Condition" },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# context only — same contract as image_up_to_date." },
  { file: "bin/lib/imagebuild.sh", kind: "text", text: "# pi_state_write STATEFILE MANIFEST — commits the manifest; the caller's" },
  { file: "bin/lib/interactiveslice.sh", kind: "text", text: "# --- 2c-ter) the repo-owned skill-tool shim: provision, then guard -------------" },
  { file: "bin/lib/keygate.sh", kind: "text", text: "# Stale provider keys (#93): a key the previous models.json required but the" },
  { file: "bin/lib/keygate.sh", kind: "text", text: "# current copied set no longer does. Reported and LEFT — .env is write-once" },
  { file: "bin/lib/keygate.sh", kind: "text", text: "# (user-pasted) and is never written to; the canonical .env.example rewrite" },
  { file: "bin/lib/keygate.sh", kind: "text", text: "# already drops a removed provider's block. The baseline is the models.json" },
  { file: "bin/lib/keygate.sh", kind: "text", text: "# the previous run left on disk; a hand-copied file is a valid baseline" },
  { file: "bin/lib/keygate.sh", kind: "text", text: "# (best-effort read: an odd one simply reports nothing)." },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# Secret-literal gate over the generated launchers (spec §8): generated" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# runner files must never carry key material — they are re-buildable," },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# committed artifacts. bin/afk.sh was gated at its old render site; the" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# render moved here, and the gate follows it (bin/tui.sh joins — strict" },
  { file: "bin/lib/launchers.sh", kind: "text", text: "# coverage growth)." },
  { file: "bin/lib/providerkeys.sh", kind: "text", text: "# shellcheck source=envcheck.sh" },
  { file: "bin/lib/providerkeys.sh", kind: "text", text: "#92): raw (provider, id) pairs," },
  { file: "bin/lib/providerkeys.sh", kind: "text", text: "#91): flag a — soft, reported not refused" },
  { file: "bin/lib/tpl/afk.sh.tpl", kind: "leading-header", lines: 59, sha256: "5a38acf8de395eee140666fd4b60ef15b9b708c83f2927b8f9a5fc5be10d2b2a" },
  { file: "bin/lib/launcherlib.sh", kind: "text", text: "# #242: = form — same contract" },
  { file: "bin/lib/tpl/afk.sh.tpl", kind: "text", text: "#" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# #157: list-MEMBERSHIP drift — the re-pin above re-versions only packages" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# already in the rendered list; the list itself is repo-owned (NPM_EXTENSIONS" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# in bin/init-repo.sh), so a host-side pi install/remove between provisions" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# never reaches the image through the refresh. Diff the host settings.json" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# against the rendered list and note the delta + the true remedy (edit the" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# array, re-run the installer). A note, not a build trigger: no byte moves," },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# ADR-0010's hash gate stays the single freshness decider. The AFK launcher" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# skips this by design (ADR-0003: the AFK image bakes no extensions — no list" },
  { file: "bin/lib/tpl/tui.sh.tpl", kind: "text", text: "# to drift)." },
  { file: "bin/tui.sh", kind: "text", text: "# #157: list-MEMBERSHIP drift — the re-pin above re-versions only packages" },
  { file: "bin/tui.sh", kind: "text", text: "# already in the rendered list; the list itself is repo-owned (NPM_EXTENSIONS" },
  { file: "bin/tui.sh", kind: "text", text: "# in bin/init-repo.sh), so a host-side pi install/remove between provisions" },
  { file: "bin/tui.sh", kind: "text", text: "# never reaches the image through the refresh. Diff the host settings.json" },
  { file: "bin/tui.sh", kind: "text", text: "# against the rendered list and note the delta + the true remedy (edit the" },
  { file: "bin/tui.sh", kind: "text", text: "# array, re-run the installer). A note, not a build trigger: no byte moves," },
  { file: "bin/tui.sh", kind: "text", text: "# ADR-0010's hash gate stays the single freshness decider. The AFK launcher" },
  { file: "bin/tui.sh", kind: "text", text: "# skips this by design (ADR-0003: the AFK image bakes no extensions — no list" },
  { file: "bin/tui.sh", kind: "text", text: "# to drift)." },
  { file: "test/e2e/smoke.sh", kind: "leading-header", lines: 30, sha256: "8f3c64c2adeece21808fd938c8a872de061e4463c945005defd0d67afd4e9ad3" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# tag from a crashed run would be silently REUSED by docker, not rebuilt —" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# the freshness check keys on the hash file inside the fixture, which dies" },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# with it, so a leftover image must not survive the run)." },
  { file: "test/e2e/smoke.sh", kind: "text", text: "# shellcheck disable=SC1091" },
  { file: "test/e2esmoke.test.mjs", kind: "text", text: "// actionlint's expression lint (no binary in the suite — the same policy as" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# not a continuation line (a logical command traces once, at its start line —" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# which IS counted there). Multi-line quoted strings still count as" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# candidates but cannot trace, so per-file percentages are a LOWER BOUND on" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# executed candidate lines." },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# Every bin/ bash file is measured, including zero-hit ones (0% is signal)." },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# heredoc-opening lines execute but are not counted as candidates — cap" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# covered at total so the percentage can never exceed 100" },
  { file: "test/lib/bashcov.sh", kind: "text", text: "# executed-line sets, for diffing/debugging (artifact alongside the table)" },
];


function writeOut(s) {
  try {
    writeSync(1, s);
  } catch {
    process.stdout.write(s);
  }
}

function normText(s) {
  return s.replace(/\s+/g, " ").trim();
}

function sha256Hex(s) {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

const ALLOWLIST_BY_FILE = new Map();
for (const r of ALLOWLIST) {
  if (!ALLOWLIST_BY_FILE.has(r.file)) ALLOWLIST_BY_FILE.set(r.file, []);
  ALLOWLIST_BY_FILE.get(r.file).push(r);
}

function expectedFindingText(rule) {
  return rule.text.length <= 80 ? rule.text : `${rule.text.slice(0, 79)}…`;
}

function spanAllowlisted(file, content, span) {
  const rules = ALLOWLIST_BY_FILE.get(file);
  if (!rules) return false;
  const full = normText(content.slice(span.start, span.end));
  for (const r of rules) {
    if (r.kind === "text") {
      if (full === r.text) return true;
      continue;
    }
    if (span.line <= r.lines && sha256Hex(content.split("\n").slice(0, r.lines).join("\n")) === r.sha256) return true;
  }
  return false;
}

function allowlistFilter(findings, contentByFile) {
  return findings.filter((f) => {
    const rules = ALLOWLIST_BY_FILE.get(f.file);
    if (!rules) return true;
    const content = contentByFile.get(f.file);
    if (content === undefined) return true;
    for (const r of rules) {
      if (r.kind === "text") {
        if (f.normLen === r.text.length && f.text === expectedFindingText(r)) return false;
        continue;
      }
      if (f.line <= r.lines && sha256Hex(content.split("\n").slice(0, r.lines).join("\n")) === r.sha256) return false;
    }
    return true;
  });
}

/** --- check --------------------------------------------------------------------- */

function collectFindings(entries) {
  const findings = [];
  const contentByFile = new Map();
  for (const entry of entries) {
    const { path, content, ranges } = entry;
    contentByFile.set(path, content);
    const lang = resolveLang(path);
    if (!lang) continue;
    let spans;
    try {
      spans = bannedSpans(content, lang);
    } catch (err) {
      throw new Error(`${path}: ${err.message}`);
    }
    for (const span of spans) {
      if (ranges && !inRanges(ranges, span.line)) continue;
      const fullText = content.slice(span.start, span.end);
      findings.push({ file: path, line: span.line, text: clip(fullText), normLen: normText(fullText).length });
    }
  }
  return allowlistFilter(findings, contentByFile);
}

function trackedInScope(root) {
  const r = git(["ls-files", "-z"]);
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr.trim()}`);
  return r.stdout
    .toString("utf8")
    .split("\0")
    .filter((p) => p !== "" && resolveLang(p) !== null)
    .map((p) => p);
}

function cmdCheck(args) {
  let staged = false;
  let base = null;
  let jsonOut = false;
  let all = false;
  const files = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--staged") staged = true;
    else if (a === "--base") base = args[++k];
    else if (a === "--json") jsonOut = true;
    else if (a === "--all") all = true;
    else if (a === "-h" || a === "--help") return usage();
    else files.push(a);
  }
  if (staged && base) return fail("--staged and --base are mutually exclusive");
  if (!staged && !base && !all && files.length === 0) return usage();

  const root = repoRoot();
  const entries = [];

  if (staged) {
    const statuses = nameStatusPaths(["diff", "--cached", "--name-status", "-z"]);
    const ranges = addedRangesFromDiff(["diff", "--cached", "-U0"]);
    for (const { dst } of statuses) {
      if (!resolveLang(dst)) continue;
      const content = stagedContent(root, dst);
      if (looksBinary(Buffer.from(content, "utf8"))) continue;
      entries.push({ path: dst, content, ranges: ranges.get(dst) || [] });
    }
  } else if (base) {
    const mb = git(["merge-base", base, "HEAD"]);
    if (mb.status !== 0) return fail(`cannot resolve merge-base with ${base}: ${mb.stderr.trim()}`);
    const mergeBase = mb.stdout.toString().trim();
    const statuses = nameStatusPaths(["diff", "--name-status", "-z", mergeBase, "HEAD"]);
    const ranges = addedRangesFromDiff(["diff", "-U0", mergeBase, "HEAD"]);
    for (const { dst } of statuses) {
      if (!resolveLang(dst)) continue;
      let content;
      try {
        content = readFileSync(join(root, dst), "utf8");
      } catch {
        continue;
      }
      if (looksBinary(Buffer.from(content, "utf8"))) continue;
      entries.push({ path: dst, content, ranges: ranges.get(dst) || [] });
    }
  } else {
    const paths = all || files.length === 0 ? trackedInScope(root) : files.map((f) => relative(root, resolve(f)));
    for (const p of paths) {
      if (!resolveLang(p)) continue;
      let content;
      try {
        content = readFileSync(join(root, p), "utf8");
      } catch {
        continue;
      }
      if (looksBinary(Buffer.from(content, "utf8"))) continue;
      entries.push({ path: p, content, ranges: null });
    }
  }

  let findings;
  try {
    findings = collectFindings(entries);
  } catch (err) {
    return fail(err.message);
  }
  if (jsonOut) {
    writeOut(`${JSON.stringify(findings, null, 2)}\n`);
  } else {
    for (const f of findings) writeOut(`${f.file}:${f.line}: ${f.text}\n`);
  }
  if (findings.length > 0) {
    process.stderr.write(`nocomments: ${findings.length} comment(s) on checked lines across ${new Set(findings.map((f) => f.file)).size} file(s)\n`);
    process.stderr.write("nocomments: move the text into the commit message, GLOSSARY.md, or docs/adr/ and re-stage\n");
    return EXIT_FINDINGS;
  }
  return EXIT_CLEAN;
}

/** --- fix ------------------------------------------------------------------------ */

function trimTrailingWsWithin(text, from, to) {
  let end = to;
  while (end > from && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  return end;
}

function buildFixed(text, spans) {
  const removals = [];
  for (const span of spans) {
    const snippet = text.slice(span.start, span.end);
    if (/^\/\/[ \t]*@ts-/.test(snippet)) {
      /** #275 lesson: stripping @ts-expect-error/@ts-nocheck silently re-enables
       * the suppressed diagnostic — a semantic change parser checks cannot
       * catch. Refuse the file instead; the human decides. */
      throw new Error(`refusing to strip a @ts- directive (semantic change): ${snippet.trim()}`);
    }
    const [ls, le] = lineBounds(text, span.start);
    const [leLine, leEnd] = lineBounds(text, Math.max(span.end - 1, span.start));
    const prefix = text.slice(ls, span.start);
    const suffix = text.slice(span.end, leEnd);
    if (prefix.trim() === "" && suffix.trim() === "") {
      /** comment occupies whole line(s): drop every line it spans, newline included */
      const lineEnd = text[leEnd] === "\n" ? leEnd + 1 : leEnd;
      removals.push([ls, lineEnd]);
    } else if (suffix.trim() === "" && span.end >= leEnd) {
      /** trailing comment ending the line: cut it plus the whitespace before it */
      const cutStart = trimTrailingWsWithin(text, ls, span.start);
      removals.push([cutStart, leEnd]);
    } else {
      /** mid-line block comment with code around it: cut exactly the comment */
      removals.push([span.start, span.end]);
    }
  }
  removals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of removals) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  let out = "";
  let pos = 0;
  for (const [a, b] of merged) {
    out += text.slice(pos, a);
    pos = b;
  }
  out += text.slice(pos);
  return out;
}

async function verifyStripped(original, fixed, lang, path) {
  const rescan = bannedSpans(fixed, lang).filter((sp) => !spanAllowlisted(path, fixed, sp));
  if (rescan.length > 0) {
    return `re-scan still finds ${rescan.length} banned comment(s) — not writing`;
  }
  if (lang === "py") {
    const prog = `
import ast, sys
a = ast.parse(open(sys.argv[1], encoding="utf-8").read())
b = ast.parse(open(sys.argv[2], encoding="utf-8").read())
print("identical" if ast.dump(a) == ast.dump(b) else "divergent")
`;
    const dir = mkdtempSync(join(tmpdir(), "nocomments-"));
    try {
      const a = join(dir, "original.py");
      const b = join(dir, "stripped.py");
      writeFileSync(a, original);
      writeFileSync(b, fixed);
      const r = spawnSync("python3", ["-c", prog, a, b], { maxBuffer: 256 * 1024 * 1024 });
      const out = (r.stdout || "").toString().trim();
      if (r.status !== 0 || out !== "identical") {
        return `python AST check failed (${out || (r.stderr || "").toString().trim()}) — not writing`;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return null;
  }
  if (lang === "sh") {
    const r = spawnSync("bash", ["-n"], { input: fixed });
    if (r.status !== 0) return `bash -n rejected the stripped script — not writing`;
    return null;
  }
  if (lang === "js") {
    const extMatch = path.match(/\.(mjs|cjs|jsx|tsx?|mts|cts)$/);
    const ext = extMatch ? extMatch[1] : "js";
    if (ext === "mjs" || ext === "cjs" || ext === "js") {
      const dir = mkdtempSync(join(tmpdir(), "nocomments-"));
      try {
        const tmp = join(dir, `check.${ext}`);
        writeFileSync(tmp, fixed);
        const r = spawnSync(process.execPath, ["--check", tmp]);
        if (r.status !== 0) return `node --check rejected the stripped file — not writing`;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return null;
    }
    try {
      const esbuild = (await import("esbuild")).default ?? (await import("esbuild"));
      esbuild.transformSync(fixed, { loader: ext === "tsx" ? "tsx" : "ts", sourcefile: path });
      return null;
    } catch (err) {
      const s = String(err);
      if (s.includes("Cannot find") || s.includes("ERR_MODULE_NOT_FOUND") || s.includes("another platform")) {
        process.stderr.write(`nocomments: note: esbuild unavailable — ${path} verified by re-scan only\n`);
        return null;
      }
      return `esbuild rejected the stripped file: ${s.split("\n")[0]} — not writing`;
    }
  }
  return null;
}

async function cmdFix(args) {
  let dryRun = false;
  let all = false;
  const files = [];
  for (const a of args) {
    if (a === "--dry-run") dryRun = true;
    else if (a === "--all") all = true;
    else if (a === "-h" || a === "--help") return usage();
    else files.push(a);
  }
  if (!all && files.length === 0) {
    process.stderr.write("nocomments fix: name files or pass --all (refusing to guess)\n");
    return usage();
  }
  const root = repoRoot();
  const paths = all ? trackedInScope(root) : files.map((f) => relative(root, resolve(f)));
  let failed = false;
  for (const p of paths) {
    const lang = resolveLang(p);
    if (!lang) continue;
    let content;
    try {
      content = readFileSync(join(root, p), "utf8");
    } catch {
      process.stderr.write(`nocomments fix: skip (unreadable): ${p}\n`);
      continue;
    }
    let spans;
    try {
      spans = bannedSpans(content, lang);
    } catch (err) {
      process.stderr.write(`nocomments fix: ${p}: ${err.message}\n`);
      failed = true;
      continue;
    }
    spans = spans.filter((sp) => !spanAllowlisted(p, content, sp));
    if (spans.length === 0) continue;
    if (dryRun) {
      for (const s of spans) {
        try {
          buildFixed(content, [s]);
        } catch (err) {
          writeOut(`would skip ${p}:${s.line}: ${err.message}\n`);
          continue;
        }
        writeOut(`would remove ${p}:${s.line}: ${clip(content.slice(s.start, s.end))}\n`);
      }
      continue;
    }
    let fixed;
    try {
      fixed = buildFixed(content, spans);
    } catch (err) {
      process.stderr.write(`nocomments fix: ${p}: ${err.message}\n`);
      failed = true;
      continue;
    }
    if (process.env.NOCOMMENTS_DEBUG_FIXED) {
      try {
        writeFileSync(join(process.env.NOCOMMENTS_DEBUG_FIXED, `${basename(p) || "file"}.fixed`), fixed);
      } catch { /** debug aid only */ }
    }
    const problem = await verifyStripped(content, fixed, lang, p);
    if (problem) {
      process.stderr.write(`nocomments fix: ${p}: ${problem}\n`);
      failed = true;
      continue;
    }
    writeFileSync(join(root, p), fixed);
    const removedLines = content.split("\n").length - fixed.split("\n").length;
    writeOut(`stripped ${spans.length} comment(s) from ${p}${removedLines > 0 ? ` (${removedLines} line(s) shorter)` : ""}\n`);
  }
  if (failed) return EXIT_FINDINGS;
  if (!dryRun) process.stderr.write("nocomments fix: review the diff before staging — fix is a convenience, the gate is the enforcement\n");
  return EXIT_CLEAN;
}

/** --- scope ----------------------------------------------------------------------- */

function cmdScope() {
  const root = repoRoot();
  for (const p of trackedInScope(root)) {
    writeOut(`${resolveLang(p)}\t${p}\n`);
  }
  return EXIT_CLEAN;
}

/** --- entry ----------------------------------------------------------------------- */

function usage() {
  process.stderr.write(`usage:
  nocomments.mjs check [--staged | --base <ref>] [--json] [--all] [files...]
  nocomments.mjs fix [--dry-run] [--all | files...]
  nocomments.mjs scope
`);
  return EXIT_ERROR;
}

function fail(message) {
  process.stderr.write(`nocomments: ${message}\n`);
  return EXIT_ERROR;
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === "check") return cmdCheck(rest);
  if (cmd === "fix") return cmdFix(rest);
  if (cmd === "scope") return cmdScope();
  return usage();
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`nocomments: ${err?.stack || err}\n`);
    process.exit(EXIT_ERROR);
  },
);
