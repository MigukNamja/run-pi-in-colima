/**
 * fix-verify.mjs — fix mode's verification half: the stripped text is
 * re-lexed (zero banned spans may remain) and re-checked with the language's
 * own parser before anything is written — python: identical AST dumps; sh:
 * bash -n; js: node --check; ts/tsx: esbuild transformSync when the
 * devDependency imports (skipped with a note otherwise).
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bannedSpans } from "./scan.mjs";
import { spanAllowlisted } from "./allowlist.mjs";

const PY_AST_PROG = `
import ast, sys
a = ast.parse(open(sys.argv[1], encoding="utf-8").read())
b = ast.parse(open(sys.argv[2], encoding="utf-8").read())
print("identical" if ast.dump(a) == ast.dump(b) else "divergent")
`;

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
