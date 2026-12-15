import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { cpTree } from "../../harness/lib/cptree.mjs";

export const REPO = resolve(import.meta.dirname, "..", "..");
export const SCANNER = join(REPO, "scanners", "src", "graphscan.py");

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

export function gitTrimmed(cwd, argv) {
  const r = spawnSync("git", argv, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

export const fn = (name, calls = []) => `${name}_run() {\n${calls.map((c) => `  ${c}_run\n`).join("")}  :\n}\n`;

export const baselineJson = (up = []) => JSON.stringify({ rules: { A1_cycles: [], A3_depth: {}, A4_upward_edges: up } });
export const manifestJson = (echelons) => JSON.stringify({ echelons });

export function echelonTree({ modules, echelons, up = [] }) {
  const files = { ".complexity-echelons.json": manifestJson(echelons), ".complexity-baseline.json": baselineJson(up) };
  for (const [name, calls] of Object.entries(modules)) files[`bin/${name}.sh`] = fn(name, calls);
  return files;
}

export const BASE = () => echelonTree({ modules: { a: ["b"], b: ["c"], c: [] }, echelons: { a: 30, b: 20, c: 10 } });

export function writeTree(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

export function makeEchelonRepo(files) {
  const dir = mkdtempSync(join(tmpdir(), "echelon-"));
  gitTrimmed(dir, ["init", "-q", "-b", "main"]);
  writeTree(dir, files);
  gitTrimmed(dir, ["add", "-A"]);
  gitTrimmed(dir, ["commit", "-qm", "base"]);
  gitTrimmed(dir, ["checkout", "-qb", "work"]);
  return dir;
}

export function commitOn(dir, files, remove = []) {
  for (const p of remove) gitTrimmed(dir, ["rm", "-q", p]);
  writeTree(dir, files);
  gitTrimmed(dir, ["add", "-A"]);
  gitTrimmed(dir, ["commit", "-q", "--allow-empty", "-m", "head"]);
}

export function copyChecker(dir) {
  mkdirSync(join(dir, "scanners", "src"), { recursive: true });
  cpTree(join(REPO, "scanners", "src", "graphscan.py"), join(dir, "scanners", "src", "graphscan.py"));
  cpTree(join(REPO, "scanners", "src", "graphscanlib"), join(dir, "scanners", "src", "graphscanlib"), { recursive: true, filter: (s) => !s.includes("__pycache__") });
}

export function gate(dir, base = "main") {
  const args = [SCANNER, "--gate", dir, ...(base ? ["--base", base] : [])];
  const r = spawnSync("python3", args, { encoding: "utf8", env: { ...process.env, VERIFY_BASE: "" } });
  const lines = r.stdout.split("\n").filter(Boolean);
  return { status: r.status, findings: lines.filter((l) => l.startsWith("FINDING ")), notes: lines.filter((l) => l.startsWith("# ")), out: r.stdout, err: r.stderr };
}

export function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}
