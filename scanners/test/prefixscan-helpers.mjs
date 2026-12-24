import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { nonRepoDir } from "../../harness/lib/nonrepodir.mjs";

const SCANNER = resolve(import.meta.dirname, "..", "src", "prefixscan.py");
const SCANNER_LIB = resolve(import.meta.dirname, "..", "src", "prefixscanlib");
export const BASELINE = ".prefixgroup-baseline.json";

export function prefixScanTree(spec) {
  const root = nonRepoDir("prefixscan-");
  for (const [path, body] of Object.entries(spec)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body ?? "");
  }
  return root;
}

export const files = (dir, prefix, n, ext = ".mjs") => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}/${prefix}-f${i}${ext}`, ""]));
export const scan = (root, args = []) => {
  if (!existsSync(SCANNER_LIB)) throw new Error("scanners/src/prefixscanlib is gone — the entry's topic modules must stay importable (libcoveragemap row pins this path)");
  return spawnSync("python3", [SCANNER, ...args, root], { encoding: "utf8" });
};
export const check = (root, args = []) => scan(root, ["--check", "--json", ...args]);
export const base = (root, entries) => writeFileSync(join(root, BASELINE), JSON.stringify({ entries }));
export const found = (r) => JSON.parse(r.stdout).violations;

export function prefixScanSnapshot(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      statSync(full).isDirectory() ? walk(full) : out.push([full, statSync(full).mtimeMs, readFileSync(full, "utf8")]);
    }
  };
  walk(root);
  return JSON.stringify(out);
}


export function gitOrFail(root, argv) {
  const r = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...argv], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

export function committed(spec) {
  const root = prefixScanTree(spec);
  gitOrFail(root, ["init", "-q", "-b", "main"]);
  gitOrFail(root, ["add", "-A"]);
  gitOrFail(root, ["commit", "-qm", "base"]);
  return root;
}

export const fix = (root, dir = ".", args = []) => scan(root, [`--fix=${dir}`, ...args]);
export const run = (root, file) => spawnSync("node", [join(root, file)], { encoding: "utf8" });
export const read = (root, path) => readFileSync(join(root, path), "utf8");
