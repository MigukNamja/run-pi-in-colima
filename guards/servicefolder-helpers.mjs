/**
 * Service-folder family kit — ship-manifest plumbing.
 *
 * The ship list is the single source of truth for what ships;
 * every helper here reads `shipmanifest.sh` (memoized per process) or the
 * git worktree and hands raw facts to the suites. The family's script paths
 * and README-contract section names live here too.
 */

import assert from "node:assert/strict";

import { spawnSync } from "node:child_process";

import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");

const SHIPMANIFEST = join(ROOT, "bin", "lib", "slice", "shipmanifest.sh");

export const GUIDE = "docs/architecture/domain-map.md";

export const INTERFACE_SECTION = "## Interface";

export const CONTRACT_SECTIONS = ["## What crosses the seam", INTERFACE_SECTION, "## Invariants", "## Error modes", "## Index"];

export const RENDER = join(ROOT, "bin", "lib", "slice", "render.sh");
export const SENTENCES = join(ROOT, "bin", "lib", "sentences.sh");

export const shipMemo = new Map();
export function ship(expression) {
  if (shipMemo.has(expression)) return shipMemo.get(expression);
  const r = spawnSync("bash", ["-c", `source "${SHIPMANIFEST}"; ${expression}`], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `shipmanifest.sh must source and answer (${expression}): ${r.stderr}`);
  const rows = r.stdout.split("\n").filter(Boolean);
  shipMemo.set(expression, rows);
  return rows;
}

export const modules = () => ship("shipmanifest_service_entries");
export const hostOnlyFolders = () => ship("shipmanifest_host_only_folders");

export function moduleFolders(names) {
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(SHIPMANIFEST)}; for m in "$@"; do printf '%s\\0' "$m=$(shipmanifest_service_source "$m")"; done`, "module-folders", ...names],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `shipmanifest_service_source over ${names.length} modules: ${r.stderr}`);
  const map = new Map();
  for (const seg of r.stdout.split("\0").filter(Boolean)) {
    const eq = seg.indexOf("=");
    map.set(seg.slice(0, eq), seg.slice(eq + 1));
  }
  return map;
}

export const serviceFolders = () => [...new Set(moduleFolders(modules()).values())].filter((f) => f !== ".sandcastle").sort();

export function trackedCounts(paths) {
  const uniq = [...new Set(paths)];
  const r = spawnSync("git", ["ls-files", "--", ...uniq], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files over ${uniq.length} paths: ${r.stderr}`);
  const counts = new Map(uniq.map((p) => [p, 0]));
  for (const p of r.stdout.split("\n").filter(Boolean)) counts.set(p, (counts.get(p) ?? 0) + 1);
  return counts;
}

export function trackedSuites(folders) {
  const r = spawnSync("git", ["ls-files", "--", ...folders.map((f) => `${f}/test/*.test.mjs`)], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files over ${folders.length} suite globs: ${r.stderr}`);
  const byFolder = new Map(folders.map((f) => [f, []]));
  for (const p of r.stdout.split("\n").filter(Boolean)) {
    const f = folders.find((name) => p.startsWith(`${name}/test/`));
    if (f) byFolder.get(f).push(p);
  }
  return byFolder;
}

export function existAll(relPaths) {
  const uniq = [...new Set(relPaths)];
  const r = spawnSync("bash", ["-c", 'for p in "$@"; do [ -e "$p" ] && printf \'%s\\0\' "$p"; done\nexit 0', "exist-all", ...uniq], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `existence probe over ${uniq.length} paths failed: ${r.stderr}`);
  return new Set(r.stdout.split("\0").filter(Boolean));
}

export function srcEntries(folders) {
  const r = spawnSync(
    "bash",
    ["-c", 'for d in "$@"; do for e in "$d"/src/* "$d"/src/.[!.]*; do [ -e "$e" ] && printf \'%s\\0\' "$e"; done; done\nexit 0', "src-entries", ...folders],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `src listings over ${folders.length} folders failed: ${r.stderr}`);
  const byFolder = new Map(folders.map((f) => [f, []]));
  for (const p of r.stdout.split("\0").filter(Boolean)) {
    const f = folders.find((name) => p.startsWith(`${name}/src/`));
    if (f) byFolder.get(f).push(p.slice(f.length + 5));
  }
  return byFolder;
}
