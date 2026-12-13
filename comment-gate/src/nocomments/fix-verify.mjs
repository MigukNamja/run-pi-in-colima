/**
 * fix-verify.mjs — fix mode's verification half: the stripped text is
 * re-lexed (zero banned spans may remain) and re-checked with the language's
 * own parser before anything is written — python: identical AST dumps; sh:
 * bash -n; js: node --check; ts/tsx: esbuild transformSync when the
 * devDependency imports (skipped with a note otherwise).
 */

import assert from "node:assert/strict";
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
  assert(typeof fixed === "string", `the stripped text arrived as ${typeof fixed} — fix hands it the file text with the banned spans already removed`);
  assert(typeof path === "string" && path !== "", `the re-scan verdict is keyed to ${JSON.stringify(path)} — the allowlist matchers read the file's rules by path`);
  const rescan = bannedSpans(fixed, lang).filter((sp) => !spanAllowlisted(path, fixed, sp));
  if (rescan.length > 0) {
    return `re-scan still finds ${rescan.length} banned comment(s) — not writing`;
  }
  return verifyByParser(original, fixed, lang, path);
}

function verifyByParser(original, fixed, lang, path) {
  assert(typeof lang === "string", `the parser check was routed for ${JSON.stringify(lang)}, not the resolved language — verifyStripped hands it the language the entry resolved to`);
  assert(typeof fixed === "string" && typeof original === "string", `the parser check compared ${typeof original} with ${typeof fixed} — it receives the file text before and after the strip`);
  if (lang === "py") return verifyPython(original, fixed);
  if (lang === "sh") return verifySh(fixed);
  if (lang === "js") return verifyJs(fixed, path);
  return null;
}

function verifyPython(original, fixed) {
  assert(typeof original === "string", `the AST check wrote the original as ${typeof original} — verifyByParser hands it the file text before the strip`);
  assert(typeof fixed === "string", `the AST check wrote the stripped file as ${typeof fixed} — it is the text that must parse to the same tree`);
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
  assert(r !== null && typeof r === "object", `the verdict read the probe result as ${typeof r} — verifyPython hands it what python3's spawnSync answered`);
  assert(Buffer.isBuffer(r.stdout) || r.stdout === null, `the verdict read stdout as ${typeof r.stdout} — a spawn answers bytes, or nothing where the probe never started`);
  const out = (r.stdout || "").toString().trim();
  if (r.status !== 0 || out !== "identical") {
    return `python AST check failed (${out || (r.stderr || "").toString().trim()}) — not writing`;
  }
  return null;
}

function verifySh(fixed) {
  assert(typeof fixed === "string", `bash -n was handed ${typeof fixed} — verifyByParser hands it the stripped script text`);
  const r = spawnSync("bash", ["-n"], { input: fixed });
  assert(r.status === null || typeof r.status === "number", `the parse verdict read status as ${typeof r.status} — a spawn answers an exit code, or null where bash never started`);
  if (r.status !== 0) return "bash -n rejected the stripped script — not writing";
  return null;
}

async function verifyJs(fixed, path) {
  assert(typeof fixed === "string", `the JS check received ${typeof fixed} — verifyByParser hands it the stripped file text`);
  assert(typeof path === "string" && path !== "", `the JS check routed by ${JSON.stringify(path)} — the extension the name carries picks node --check or esbuild`);
  const extMatch = path.match(/\.(mjs|cjs|jsx|tsx?|mts|cts)$/);
  const ext = extMatch ? extMatch[1] : "js";
  if (ext === "mjs" || ext === "cjs" || ext === "js") return verifyNodeCheck(fixed, ext);
  return verifyEsbuild(fixed, path, ext);
}

function verifyNodeCheck(fixed, ext) {
  assert(ext === "mjs" || ext === "cjs" || ext === "js", `node --check was routed for .${ext} — verifyJs sends only the plain-JS extensions here, esbuild takes the rest`);
  assert(typeof fixed === "string", `node --check wrote ${typeof fixed} — it is the stripped text the file must still parse as`);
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
  assert(typeof fixed === "string", `esbuild was handed ${typeof fixed} — verifyJs hands it the stripped text to transform`);
  assert(["jsx", "tsx", "ts", "mts", "cts"].includes(ext), `esbuild was routed for .${ext} — verifyJs sends the TypeScript-shaped extensions here and node --check the plain ones`);
  try {
    const esbuild = (await import("esbuild")).default ?? (await import("esbuild"));
    esbuild.transformSync(fixed, { loader: ext === "tsx" ? "tsx" : "ts", sourcefile: path });
    return null;
  } catch (err) {
    return esbuildVerdict(err, path);
  }
}

export function esbuildVerdict(err, path) {
  assert(err instanceof Error || typeof err === "string", `esbuild's verdict read ${typeof err} as what the transform threw — verifyEsbuild's catch hands it the import or transform failure`);
  assert(typeof path === "string" && path !== "", `the esbuild note is keyed to ${JSON.stringify(path)} — the skip note names the file it verified by re-scan only`);
  const s = String(err);
  if (s.includes("Cannot find") || s.includes("ERR_MODULE_NOT_FOUND") || s.includes("another platform")) {
    process.stderr.write(`nocomments: note: esbuild unavailable — ${path} verified by re-scan only\n`);
    return null;
  }
  return `esbuild rejected the stripped file: ${s.split("\n")[0]} — not writing`;
}
