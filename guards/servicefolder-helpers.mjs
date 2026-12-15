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
import { existsSync } from "node:fs";

import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "..");

const SHIPMANIFEST = join(ROOT, "bin", "lib", "slice", "shipmanifest.sh");

export const GUIDE = "docs/architecture/domain-map.md";

export const INTERFACE_SECTION = "## Interface";

export const CONTRACT_SECTIONS = ["## What crosses the seam", INTERFACE_SECTION, "## Invariants", "## Error modes", "## Index"];

export const RENDER = join(ROOT, "bin", "lib", "slice", "render.sh");

export const shipMemo = new Map();
export function ship(expression) {
  assert(typeof expression === "string" && expression.length > 0, `ship was asked what ${JSON.stringify(expression)} answers in shipmanifest.sh, and an empty expression sources the manifest and runs nothing — the probe answers zero rows, which every caller reads as a manifest that ships nothing rather than as a question that was never asked`);
  if (shipMemo.has(expression)) return shipMemo.get(expression);
  const r = spawnSync("bash", ["-c", `source "${SHIPMANIFEST}"; ${expression}`], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `shipmanifest.sh must source and answer (${expression}): ${r.stderr}`);
  const rows = r.stdout.split("\n").filter(Boolean);
  assert(rows.length > 0, `shipmanifest.sh answered ${expression} with nothing at all, and the callers of ship() iterate the answer — an empty ship list makes the service-folder and twin suites pass over zero folders instead of failing over a manifest that stopped answering`);
  shipMemo.set(expression, rows);
  return rows;
}

export const modules = () => {
  const list = ship("shipmanifest_service_entries");
  assert(list.every((m) => /\.(mjs|mts)$/.test(m)), `shipmanifest_service_entries named ${JSON.stringify(list.filter((m) => !/\.(mjs|mts)$/.test(m)))} as modules, and every consumer turns the name into <folder>/src/<name> — a name without a module extension points the twin and interface suites at a path that is not a file`);
  assert(list.every((m) => !m.startsWith("/") && !m.includes("..")), `shipmanifest_service_entries named ${JSON.stringify(list.find((m) => m.startsWith("/") || m.includes("..")) ?? null)} as a module, and the suites join it onto the repo root — an absolute or parent-traversing name resolves outside the tree the ship mapping is about`);
  return list;
};

export const hostOnlyFolders = () => {
  const list = ship("shipmanifest_host_only_folders");
  assert(list.every((f) => f.length > 0 && !f.endsWith("/")), `shipmanifest_host_only_folders named ${JSON.stringify(list.find((f) => f.length === 0 || f.endsWith("/")))} as a folder, and the suites read <folder>/README.md and <folder>/src out of it — a trailing slash or an empty name reads the repo root as the folder`);
  assert(list.every((f) => existsSync(join(ROOT, f))), `shipmanifest_host_only_folders names ${list.find((f) => !existsSync(join(ROOT, f)))} as installer-private, and the folder is not in the tree — the human-only guard then checks a path that does not exist and passes over nothing`);
  return list;
};

export function moduleFolders(names) {
  const r = spawnSync(
    "bash",
    ["-c", `source ${JSON.stringify(SHIPMANIFEST)}; for m in "$@"; do printf '%s\\0' "$m=$(shipmanifest_service_source "$m")"; done`, "module-folders", ...names],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `shipmanifest_service_source over ${names.length} modules: ${r.stderr}`);
  const map = new Map();
  for (const m of r.stdout.matchAll(/([^=\0]*)=([^\0]*)/g)) map.set(m[1], m[2]);
  assert(map.size === new Set(names).size, `shipmanifest_service_source answered ${map.size} folders for ${new Set(names).size} distinct modules, and the NUL-delimited read lost the rest — a module with no folder is read as "" by the twin suite and looked for under the repo root`);
  assert([...map.values()].every((f) => f.length > 0), `shipmanifest_service_source left ${JSON.stringify([...map].find(([, f]) => f.length === 0) ?? null)} without a folder, and every consumer builds <folder>/src/<module> out of the value — an empty folder resolves to a path under the repo root that is not the module`);
  return map;
}

export const serviceFolders = () => {
  const folders = [...new Set(moduleFolders(modules()).values())].filter((f) => f !== ".sandcastle").sort();
  assert(folders.length > 0, `serviceFolders derived no service folder from the ship mapping, and the interface and host-only suites loop over that list — an empty list turns every one of their checks into a loop that never runs and reports green`);
  assert(folders.every((f) => existsSync(join(ROOT, f, "src"))), `serviceFolders names ${folders.find((f) => !existsSync(join(ROOT, f, "src")))} as a service folder, and the surface derivation reads its src directory — a missing one throws ENOENT from readdirSync instead of naming the folder the mapping points at`);
  return folders;
};

export function trackedCounts(paths) {
  assert(paths.length > 0, `trackedCounts was asked how often git tracks ${paths.length} paths, and git ls-files with no pathspec lists every tracked file in the tree — the returned map would carry all of them and a caller reading a count would read the whole repo's answer instead of the paths it asked about`);
  const uniq = [...new Set(paths)];
  const r = spawnSync("git", ["ls-files", "--", ...uniq], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files over ${uniq.length} paths: ${r.stderr}`);
  const counts = new Map(uniq.map((p) => [p, 0]));
  const listed = r.stdout.split("\n").filter(Boolean);
  for (const p of listed) counts.set(p, (counts.get(p) ?? 0) + 1);
  assert(listed.length <= uniq.length, `git ls-files answered ${listed.length} paths for the ${uniq.length} this call asked about, so a path nobody asked for was counted — the twin suite reads counts.get(source) === 1, and a stray entry inflates that count into a "not tracked" refusal naming the wrong file`);
  return counts;
}

export function trackedSuites(folders) {
  assert(folders.length > 0, `trackedSuites was asked for the suites of ${folders.length} folders, and the pathspec list it builds is empty — git ls-files then lists the whole tree and the folder lookup below matches nothing, so every folder reads as having no suites at all`);
  const r = spawnSync("git", ["ls-files", "--", ...folders.map((f) => `${f}/test/*.test.mjs`)], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files over ${folders.length} suite globs: ${r.stderr}`);
  const byFolder = new Map(folders.map((f) => [f, []]));
  for (const p of r.stdout.split("\n").filter(Boolean)) {
    const f = folders.find((name) => p.startsWith(`${name}/test/`));
    if (f) byFolder.get(f).push(p);
  }
  assert([...byFolder.values()].flat().every((p) => p.endsWith(".test.mjs")), `trackedSuites matched ${[...byFolder.values()].flat().find((p) => !p.endsWith(".test.mjs"))} as a suite, and the suites are the files the runner loads — a non-suite path in the list is counted as a suite the folder has and the folder is credited with coverage it does not have`);
  return byFolder;
}

export function existAtRepoRoot(relPaths) {
  assert(relPaths.length > 0, `existAtRepoRoot was asked which of ${relPaths.length} paths exist, and the probe then runs over no arguments — it answers the empty set, which callers read as "none of the shipped entries exist" rather than as a question with nothing in it`);
  const uniq = [...new Set(relPaths)];
  const r = spawnSync("bash", ["-c", 'for p in "$@"; do [ -e "$p" ] && printf \'%s\\0\' "$p"; done\nexit 0', "exist-all", ...uniq], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `existence probe over ${uniq.length} paths failed: ${r.stderr}`);
  const present = new Set(r.stdout.split("\0").filter(Boolean));
  assert([...present].every((p) => uniq.includes(p)), `the existence probe answered ${[...present].find((p) => !uniq.includes(p))}, which was never one of the ${uniq.length} paths it was given — a caller testing existSet.has(entry) is then answered by a path from somewhere else`);
  return present;
}

export function srcEntries(folders) {
  assert(folders.length > 0, `srcEntries was asked for the src listings of ${folders.length} folders, and with no folder arguments the probe runs over nothing — every folder then reads as shipping no modules, which is how the rendered-twin census misses one`);
  const r = spawnSync(
    "bash",
    ["-c", 'for d in "$@"; do for e in "$d"/src/* "$d"/src/.[!.]*; do [ -e "$e" ] && printf \'%s\\0\' "$e"; done; done\nexit 0', "src-entries", ...folders],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `src listings over ${folders.length} folders failed: ${r.stderr}`);
  const byFolder = new Map(folders.map((f) => [f, []]));
  for (const p of r.stdout.split("\0").filter(Boolean)) {
    const f = folders.find((name) => p.startsWith(`${name}/src/`));
    if (f) byFolder.get(f).push(p.replace(`${f}/src/`, ""));
  }
  assert([...byFolder.values()].flat().every((e) => e.length > 0 && !e.includes("/")), `the src listing returned ${[...byFolder.values()].flat().find((e) => e.length === 0 || e.includes("/"))} for a folder, and the glob reads one level of <folder>/src — an entry with a separator or no name at all is a path the twin census would join onto the rendered copy as if it were a module`);
  return byFolder;
}
