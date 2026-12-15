import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { LANDING_GATES, mergeBlockedLabel } from "../afk-run/src/afksync.mjs";
import { classSteps } from "../.github/scripts/test/steplist.mjs";

export const ROOT = resolve(import.meta.dirname, "..");
export const DOC = join(ROOT, "docs", "architecture", "gates.md");
export const VERIFY = join(ROOT, ".github", "scripts", "verify-local.sh");
export const HOOKS = join(ROOT, ".githooks");
export const PKG = join(ROOT, "package.json");
export const FLOOR_VOCAB = ["hook", "human act", "launcher", "none"];

export function docText() {
  const text = readFileSync(DOC, "utf8");
  assert(text.length > 0, `${DOC} is empty; every derivation below reads an inventory that is not there and would report it as clean`);
  assert(text.includes("## The gates"), "docs/architecture/gates.md carries no '## The gates' section, so the row derivation below would read an empty table");
  return text;
}

export function pkgJson() {
  const parsed = JSON.parse(readFileSync(PKG, "utf8"));
  assert(parsed.scripts && typeof parsed.scripts === "object", `${PKG} carries no scripts object, so the gate-script derivation loops over nothing and the doc looks complete by absence`);
  assert(typeof parsed.scripts.test === "string", `package.json's scripts.test is ${JSON.stringify(parsed.scripts.test)}, and the owning-suite check derives npm test's globs from that one string`);
  return parsed;
}

export function trackedPrefixCounts(paths) {
  assert(Array.isArray(paths) && paths.length > 0, `trackedPrefixCounts was asked how often git tracks ${JSON.stringify(paths)}; git ls-files with no pathspec lists the whole tree, so a caller would read the repo's counts as the answer about these paths`);
  const unique = [...new Set(paths)];
  const r = spawnSync("git", ["ls-files", "--", ...unique], { cwd: ROOT, encoding: "utf8" });
  assert(r.status === 0, `git ls-files ${unique.join(" ")}: ${r.stderr}`);
  const map = new Map(unique.map((p) => [p, 0]));
  for (const line of r.stdout.split("\n").filter(Boolean)) {
    const owned = unique.filter((p) => line === p || line.startsWith(`${p}/`));
    for (const p of owned) map.set(p, map.get(p) + 1);
  }
  assert(map.size === unique.length, "a path asked for carries no count, so a caller reading counts.get(path) reads undefined where a missing file should read zero");
  return map;
}

export function steps() {
  const r = spawnSync("bash", [VERIFY, "--list"], { cwd: ROOT, encoding: "utf8" });
  assert(r.status === 0, `verify-local.sh --list failed: ${r.stderr}`);
  const live = r.stdout.split("\n").filter(Boolean);
  assert(live.length > 1, `verify-local.sh --list answered ${live.length} step(s); a mirror with one step cannot fail a row that claims a step the registry never runs`);
  assert(new Set(live).size === live.length, `verify-local.sh lists a step twice (${live.join(", ")}), so one step's row would read as a duplicate row rather than a missing one`);
  return live;
}

export function backticked(text, pattern) {
  assert(typeof text === "string", `backticked was handed ${typeof text} to read a backticked span out of; only text carries the backticks this derivation matches`);
  const found = [...text.matchAll(new RegExp("`(" + pattern + ")`", "g"))].map((m) => m[1]);
  assert(found.every((span) => span !== ""), `the pattern ${pattern} matched an empty backticked span, and a row naming "" would pass the existence checks it is supposed to refuse`);
  return found;
}

export function gateRows() {
  const text = docText();
  const start = text.indexOf("## The gates");
  const end = text.indexOf("## The evals");
  assert(start > 0 && end > start, `docs/architecture/gates.md must carry '## The gates' before '## The evals' and carries the first at ${start} and the second at ${end}, or the slice below reads past the table it is meant to parse`);
  const rows = text
    .slice(start, end)
    .split("\n")
    .filter((line) => line.startsWith("| `") && line.includes("|"))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()))
    .filter((cells) => cells.length >= 6);
  assert(rows.length > 1, `the gates section carried ${rows.length} row(s); a table with one row cannot fail a step that has no row at all`);
  assert(rows.every((cells) => cells.every((cell) => cell !== "")), `a gates row carries an empty cell: ${rows.filter((cells) => cells.includes("")).map((cells) => cells[0]).join(", ")}`);
  return rows;
}

export function floorTokens(cells) {
  assert(Array.isArray(cells) && cells.length > 4, `floorTokens read the floor cell of a row with ${cells?.length} cells; the vocabulary claim lives in the fifth, so a short row's tokens would be another column's prose`);
  const cell = cells[4];
  const head = cell.includes(" — ") ? cell.slice(0, cell.indexOf(" — ")) : cell;
  const tokens = head.replaceAll("*", "").split("+").map((t) => t.trim()).filter(Boolean);
  assert(tokens.length > 0, `the row "${cells[0]}" claims no floor token, so its cell is prose rather than a falsifiable claim about this machine`);
  return tokens;
}

export function executorFlagTokens(cells) {
  assert(Array.isArray(cells) && cells.length > 2, `executorFlagTokens read the executor cell of a row with ${cells?.length} cells; a short row's flags would be scraped from a judgement or wiring cell instead`);
  assert(cells[2].includes("`"), `the "${cells[0]}" row's executor cell carries no backticked command (${cells[2].slice(0, 60)}), so the hook-floor check derived no invocation from it at all`);
  const flags = [];
  for (const code of backticked(cells[2], "[^`]+")) {
    for (const m of code.matchAll(/--[\w-]+(?:[ =][^`\s|]+)?/g)) flags.push(m[0].trim());
  }
  return [...new Set(flags)];
}

export function hookFileTexts() {
  const names = readdirSync(HOOKS);
  assert(names.length > 0, `nothing is in ${HOOKS} (${names.length} entries), so no floor cell claiming hook could be backed by an invocation there`);
  const texts = names.map((hook) => [`.githooks/${hook}`, readFileSync(join(HOOKS, hook), "utf8")]);
  assert(texts.every(([, text]) => text.length > 0), `a .githooks/ file is empty (${texts.filter(([, t]) => t.length === 0).map(([n]) => n).join(", ")}), so it invokes nothing and the floors it would back read as unbacked`);
  return texts;
}

export function gateStepListFromHooks() {
  const steps = classSteps("push");
  assert(Array.isArray(steps) && steps.length > 0, `the registry's push class carries ${steps?.length} step(s) — none, so every hook-floor row would be judged by the flag fallback rather than by the registry`);
  assert(new Set(steps).size === steps.length, `the registry's push class lists ${steps.length} steps and ${new Set(steps).size} distinct ones (${steps.join(", ")}), so the hook-backed set would be smaller than the registry it mirrors`);
  return new Set(steps);
}

export function hookBackedSteps(rows) {
  assert(Array.isArray(rows) && rows.length > 0, `hookBackedSteps judged ${rows?.length} rows; an empty table backs no floor claim, so the human-act suite would pass by having nothing to check`);
  const backed = gateStepListFromHooks();
  const recorded = new Set(backed);
  const hookText = hookFileTexts().map(([, text]) => text).join("\n");
  for (const cells of rows) {
    const step = cells[0].replaceAll("`", "");
    if (recorded.has(step)) continue;
    const flags = executorFlagTokens(cells);
    if (flags.length > 0 && flags.every((f) => hookText.includes(f))) backed.add(step);
  }
  assert(backed.size >= recorded.size, `the hook invocation fallback ended with ${backed.size} backed steps against the registry's ${recorded.size}, so a hook floor would be judged against a set that lost an entry`);
  return backed;
}

export function assertLauncherRow(cells, ids, live) {
  assert(Array.isArray(cells) && cells.length > 5, `assertLauncherRow judged a row with ${cells?.length} cells; the refusal cell holding the routing label is the sixth, so a short row's check reads the wrong column`);
  assert(Array.isArray(ids) && ids.length > 0, `assertLauncherRow judged one row against ${ids?.length} registered landing gate(s), which would make the registry comparison vacuous`);
  const name = cells[0].replaceAll("`", "");
  assert(ids.includes(name), `docs/architecture/gates.md's "${name}" row claims the launcher floor but LANDING_GATES registers only [${ids.join(", ")}] — a row advertising a landing gate the dispatch never runs`);
  assert(cells[3].includes("afk-run/src/afksync.mjs"), `the "${name}" row's wiring cell must name afk-run/src/afksync.mjs, the registry the landing dispatch reads`);
  for (const m of cells.join("|").matchAll(/--only ([a-z]+)/g))
    assert(live.includes(m[1]), `the "${name}" row routes through verify-local step "${m[1]}", which .github/scripts/verify-local.sh does not run`);
  const gate = LANDING_GATES.find((g) => g.id === name);
  assert(gate, `the "${name}" row claims the launcher floor but no registry entry matches its id`);
  const routed = mergeBlockedLabel(gate.refusalKind);
  assert(routed === "ready-for-agent" || routed === "ready-for-human", `the "${name}" landing gate's refusal kind ${gate.refusalKind} routes somewhere #570's routing table does not name`);
  assert(cells[5].includes(routed), `the "${name}" landing gate refuses as ${gate.refusalKind} → ${routed} (#570), and its refusal cell must name whose repair that is`);
}

export function docPathTokens(text) {
  assert(typeof text === "string" && text.length > 0, `docPathTokens was handed ${typeof text} of the gates doc; an empty doc names no path at all, which the tracked-path check would read as naming only tracked ones`);
  const prefixes = ["bin/", "test/", "docs/", ".github/", ".githooks/", ".pi/", "comment-gate/", "scanners/"];
  const exact = ["package.json", "AGENTS.md", ".gitleaks.toml"];
  const tokens = [...new Set(backticked(text, "[\\.A-Za-z0-9_/-]+"))];
  const paths = tokens
    .filter((token) => prefixes.some((p) => token.startsWith(p)) || exact.includes(token))
    .map((token) => (token.endsWith("/") ? token.slice(0, -1) : token));
  assert(paths.length > 0, `docs/architecture/gates.md names ${tokens.length} backticked token(s) and none of them a repo path, so the tracked check would pass on a doc that cites nothing in the tree`);
  return paths;
}

export function gateRowSuitePaths() {
  const rows = gateRows();
  const rowPaths = [];
  let claiming = 0;
  for (const cells of rows) {
    const suite = cells[cells.length - 1];
    const paths = backticked(suite, "(?:[A-Za-z0-9_.-]+/)*test/[A-Za-z0-9_./-]+\\.test\\.mjs");
    if (suite.includes("no in-repo suite")) {
      assert(paths.length === 0, `a row claiming "no in-repo suite" names one anyway: ${suite}`);
      continue;
    }
    claiming += 1;
    assert(paths.length >= 1, `a gate row must name its owning suite (or say "no in-repo suite"), got: ${suite}`);
    rowPaths.push(paths);
  }
  assert(rowPaths.length === claiming, `the gates table carries ${claiming} rows that own a suite and ${rowPaths.length} named owning-suite lists; a row that named none was dropped from the check`);
  return rowPaths;
}

export function assertPathsTracked(tokens, extra) {
  assert(Array.isArray(tokens) && tokens.length > 0, `assertPathsTracked was asked whether git tracks ${tokens?.length} path(s) the doc names; an empty list is a doc that names nothing rather than a doc that names only tracked files`);
  const tracked = trackedPrefixCounts([...tokens, ...extra]);
  for (const token of tokens) {
    assert(tracked.get(token) > 0, `docs/architecture/gates.md names ${token}, which is not tracked`);
  }
  return tracked;
}

export function assertOwningSuitesSwept(rowPaths, tracked, sweeps) {
  assert(Array.isArray(rowPaths) && rowPaths.length > 0, `assertOwningSuitesSwept walked ${rowPaths?.length} row path lists; a gate row whose owning suite never runs is the drift this check exists to refuse`);
  assert(typeof sweeps === "function", "the sweep test is a function answering whether npm test's globs match a suite path, and anything else answers every row the same way");
  for (const paths of rowPaths) {
    for (const path of paths) {
      assert(tracked.get(path) === 1, `owning suite ${path} is not tracked exactly once`);
      assert(sweeps(path), `${path} is matched by no npm-test glob, so it never runs`);
    }
  }
}