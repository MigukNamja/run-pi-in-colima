/**
 * fix.mjs — fix mode's construction and verification halves. buildFixed
 * turns banned spans into merged byte-range removals (whole-line, trailing,
 * or exact mid-line cut) and refuses @ts- directives outright; verifyStripped
 * re-lexes the stripped text and re-checks it with the language's own parser
 * before anything is written.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bannedSpans } from "./scan.mjs";
import { lineBounds } from "./spans.mjs";
import { spanAllowlisted } from "./allowlist.mjs";

const PY_AST_PROG = `
import ast, sys
a = ast.parse(open(sys.argv[1], encoding="utf-8").read())
b = ast.parse(open(sys.argv[2], encoding="utf-8").read())
print("identical" if ast.dump(a) == ast.dump(b) else "divergent")
`;

function trimTrailingWsWithin(text, from, to) {
  let end = to;
  while (end > from && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  return end;
}

export function buildFixed(text, spans) {
  const removals = spans.map((span) => removalFor(text, span));
  return applyRemovals(text, mergeRemovals(removals));
}

function removalFor(text, span) {
  const snippet = text.slice(span.start, span.end);
  if (/^\/\/[ \t]*@ts-/.test(snippet)) {
    throw new Error(`refusing to strip a @ts- directive (semantic change): ${snippet.trim()}`);
  }
  return removalBounds(text, span);
}

function removalBounds(text, span) {
  const [ls, le] = lineBounds(text, span.start);
  const [, leEnd] = lineBounds(text, Math.max(span.end - 1, span.start));
  const prefix = text.slice(ls, span.start);
  const suffix = text.slice(span.end, leEnd);
  if (prefix.trim() === "" && suffix.trim() === "") return wholeLineRemoval(text, ls, leEnd);
  if (suffix.trim() === "" && span.end >= leEnd) return trailingRemoval(text, ls, span.start, leEnd);
  return [span.start, span.end];
}

function wholeLineRemoval(text, ls, leEnd) {
  const lineEnd = text[leEnd] === "\n" ? leEnd + 1 : leEnd;
  return [ls, lineEnd];
}

function trailingRemoval(text, ls, spanStart, leEnd) {
  return [trimTrailingWsWithin(text, ls, spanStart), leEnd];
}

function mergeRemovals(removals) {
  removals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of removals) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

function applyRemovals(text, merged) {
  let out = "";
  let pos = 0;
  for (const [a, b] of merged) {
    out += text.slice(pos, a);
    pos = b;
  }
  out += text.slice(pos);
  return out;
}

export async function verifyStripped(original, fixed, lang, path) {
  const rescan = bannedSpans(fixed, lang).filter((sp) => !spanAllowlisted(path, fixed, sp));
  if (rescan.length > 0) {
    return `re-scan still finds ${rescan.length} banned comment(s) — not writing`;
  }
  return verifyByParser(original, fixed, lang, path);
}

function verifyByParser(original, fixed, lang, path) {
  if (lang === "py") return verifyPython(original, fixed);
  if (lang === "sh") return verifySh(fixed);
  if (lang === "js") return verifyJs(fixed, path);
  return null;
}

function verifyPython(original, fixed) {
  const dir = mkdtempSync(join(tmpdir(), "nocomments-"));
  try {
    const a = join(dir, "original.py");
    const b = join(dir, "stripped.py");
    writeFileSync(a, original);
    writeFileSync(b, fixed);
    const r = spawnSync("python3", ["-c", PY_AST_PROG, a, b], { maxBuffer: 256 * 1024 * 1024 });
    return pythonVerdict(r);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function pythonVerdict(r) {
  const out = (r.stdout || "").toString().trim();
  if (r.status !== 0 || out !== "identical") {
    return `python AST check failed (${out || (r.stderr || "").toString().trim()}) — not writing`;
  }
  return null;
}

function verifySh(fixed) {
  const r = spawnSync("bash", ["-n"], { input: fixed });
  if (r.status !== 0) return "bash -n rejected the stripped script — not writing";
  return null;
}

async function verifyJs(fixed, path) {
  const extMatch = path.match(/\.(mjs|cjs|jsx|tsx?|mts|cts)$/);
  const ext = extMatch ? extMatch[1] : "js";
  if (ext === "mjs" || ext === "cjs" || ext === "js") return verifyNodeCheck(fixed, ext);
  return verifyEsbuild(fixed, path, ext);
}

function verifyNodeCheck(fixed, ext) {
  const dir = mkdtempSync(join(tmpdir(), "nocomments-"));
  try {
    const tmp = join(dir, `check.${ext}`);
    writeFileSync(tmp, fixed);
    const r = spawnSync(process.execPath, ["--check", tmp]);
    if (r.status !== 0) return "node --check rejected the stripped file — not writing";
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function verifyEsbuild(fixed, path, ext) {
  try {
    const esbuild = (await import("esbuild")).default ?? (await import("esbuild"));
    esbuild.transformSync(fixed, { loader: ext === "tsx" ? "tsx" : "ts", sourcefile: path });
    return null;
  } catch (err) {
    return esbuildVerdict(err, path);
  }
}

export function esbuildVerdict(err, path) {
  const s = String(err);
  if (s.includes("Cannot find") || s.includes("ERR_MODULE_NOT_FOUND") || s.includes("another platform")) {
    process.stderr.write(`nocomments: note: esbuild unavailable — ${path} verified by re-scan only\n`);
    return null;
  }
  return `esbuild rejected the stripped file: ${s.split("\n")[0]} — not writing`;
}
