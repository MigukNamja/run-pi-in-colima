/**
 * Shared fixtures for the ccnscan suites (#622, #657, #658): one invocation
 * helper per pass, the temp-tree builders the ceilings and the function
 * ratchet's tests seed, and the mirror builder that copies the gate's own
 * files into a throwaway repo. The suites stay tables of tests; everything that
 * spawns python3 or shapes a temp tree lives here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { cpTree } from "../../../harness/lib/cptree.mjs";

export const REPO = resolve(import.meta.dirname, "..", "..", "..");
export const SCANNER = resolve(REPO, "scanners", "src", "ccnscan.py");
export const FIXTURES = resolve(import.meta.dirname, "..", "..", "..", "harness", "fixtures", "ccnscan");

export const fixture = (name) => join(FIXTURES, name);

export function runCcnscan(args) {
  return spawnSync("python3", [SCANNER, ...args], { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

export function ceilings() {
  const r = runCcnscan(["--ceilings"]);
  assert.equal(r.status, 0, `ccnscan --ceilings failed: ${r.stderr}`);
  const m = r.stdout.trim().match(/^ccn=(\d+) lines=(\d+)$/);
  assert.ok(m, `unexpected --ceilings output: ${r.stdout}`);
  return { ccn: Number(m[1]), lines: Number(m[2]) };
}

export function scanJson(root, extra = []) {
  const r = runCcnscan(["--json", "--all", ...extra, root]);
  assert.equal(r.status, 0, `ccnscan --json ${root} failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

export function extents(root) {
  const seen = new Map();
  for (const f of scanJson(root).functions) {
    seen.set(f.name, { ccn: f.ccn, lines: f.lines, line: f.line, path: f.path });
  }
  return seen;
}

export const censusLine = (out) => out.trim().split("\n").at(-1);

export const RATCHET = ".functionlength-baseline.json";

export const fnLines = (n) =>
  `export function long() {\n${Array.from({ length: n - 2 }, (_, i) => `  void ${i};`).join("\n")}\n}\n`;

export const codeLines = (n) => `${Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`;

export const jsonLines = (n) => `{\n${Array.from({ length: n - 3 }, (_, i) => `  "k${i}": ${i},`).join("\n")}\n  "last": 1\n}\n`;

export const writeTree = (root, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
};

export const fnTree = (files, total) => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-functionlength-"));
  writeTree(root, files);
  if (total !== null) writeFileSync(join(root, RATCHET), JSON.stringify({ total }) + "\n");
  return root;
};

export const tempTree = (files) => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-filelength-"));
  writeTree(root, files);
  return root;
};

export const gitTree = (files) => {
  const root = mkdtempSync(join(tmpdir(), "ccnscan-capcross-"));
  writeTree(root, files);
  for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.email=g@t", "-c", "user.name=g", "commit", "-qm", "base"]])
    spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.ok(existsSync(join(root, ".git")), `gitTree built ${root} and git init left no .git, and a tree with no history has no base for the cap-crossing rule to measure an addition against`);
  return root;
};

export const runFn = (args) => spawnSync("python3", [SCANNER, ...args], { cwd: REPO, encoding: "utf8" });

export const runFiles = (args) => spawnSync("python3", [SCANNER, ...args], { cwd: REPO, encoding: "utf8" });

export function copyScanner(dir) {
  cpTree(SCANNER, join(dir, "scanners", "src", "ccnscan.py"));
  for (const name of readdirSync(join(REPO, "scanners", "src", "ccnscanlib")).filter((n) => n.endsWith(".py")))
    cpTree(join(REPO, "scanners", "src", "ccnscanlib", name), join(dir, "scanners", "src", "ccnscanlib", name));
}

export function tempMirror(files, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ccnscan-mirror-"));
  mkdirSync(join(dir, ".github", "scripts"), { recursive: true });
  writeTree(dir, files);
  writeFileSync(join(dir, ".github", "scripts", "verify-local.sh"), readFileSync(join(REPO, ".github", "scripts", "verify-local.sh"), "utf8"));
  mkdirSync(join(dir, ".github", "scripts", "verifylocallib"), { recursive: true });
  for (const name of readdirSync(join(REPO, ".github", "scripts", "verifylocallib")))
    writeFileSync(join(dir, ".github", "scripts", "verifylocallib", name), readFileSync(join(REPO, ".github", "scripts", "verifylocallib", name), "utf8"));
  if (opts.scanner !== false) copyScanner(dir);
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["add", "-A"], { cwd: dir });
  spawnSync("git", ["-c", "user.email=g@t", "-c", "user.name=g", "commit", "-qm", "mirror"], { cwd: dir });
  return dir;
}

const withoutVerifyEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VERIFY_")));

export const runMirror = (dir, args, env = {}) =>
  spawnSync("bash", [".github/scripts/verify-local.sh", ...args], { cwd: dir, encoding: "utf8", env: { ...withoutVerifyEnv(), VERIFY_SOFT_FILE: "", ...env } });
