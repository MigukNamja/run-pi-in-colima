import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

export const STOCK_DEP = "@ai-hero/sandcastle";

const RELATIVE = /^\.{1,2}\//;
const PINNED = join("node_modules", STOCK_DEP, "dist", "main.js");
const MODULE_SCOPE_CALL = /^(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*renderedEntry\w*\s*\(/;
const sourceCache = new Map();

export function stockCliPath(root = REPO_ROOT) {
  assert(typeof root === "string" && root.length > 0, `stockCliPath resolved the pinned stock CLI under ${JSON.stringify(root)}; join() with an empty root resolves it under the process working directory, so the omission decision would read a file that is not the tree's own install`);
  const at = join(root, PINNED);
  assert(at.endsWith(PINNED), `stockCliPath built ${JSON.stringify(at)} from root ${JSON.stringify(root)} and it no longer ends in the pinned entry; a resolver pointing somewhere else makes every omission below read the wrong file`);
  return at;
}

export const STOCK_CLI = stockCliPath();

export function stockCliSkipReason(root = REPO_ROOT) {
  const cli = stockCliPath(root);
  assert(typeof cli === "string" && cli.length > 0, `stockCliSkipReason reported on ${JSON.stringify(cli)}; an empty path reads as "installed", so a tree with no install at all would run the suites that need the CLI`);
  const why = existsSync(cli)
    ? false
    : `the stock sandcastle CLI is not installed at ${JSON.stringify(cli)}; it only applies to afk.sh, so the ${STOCK_DEP} suites that render the stock entry are omitted here. Where they should run, provision with: bash bin/lib/worktreeprovision.sh`;
  assert(why === false || (typeof why === "string" && why.length > 0), `stockCliSkipReason produced ${JSON.stringify(why)} for root ${JSON.stringify(root)}; anything else lands in node:test's skip option as a truthy non-string, and the suite is then omitted with no reason a reader can act on`);
  return why;
}

export const STOCK_CLI_SKIP = stockCliSkipReason();

function moduleFile(from) {
  assert(typeof from === "string" && from.length > 0, `moduleFile resolved ${JSON.stringify(from)}; an empty value makes statSync(".") the hit, so every import graph walks the working directory instead of the file's`);
  let found = null;
  for (const candidate of [from, `${from}.mjs`, `${from}.cjs`, `${from}.js`, `${from}.mts`, join(from, "index.mjs")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      found = candidate;
      break;
    }
  }
  assert(found === null || existsSync(found), `moduleFile resolved ${JSON.stringify(from)} to ${JSON.stringify(found)}, which is not on disk; the graph search then reads a module that is not there and reports the suite loads clean`);
  return found;
}

function sources(file) {
  const at = moduleFile(file);
  assert(at !== null, `sources read the import graph of ${JSON.stringify(file)} and no module is there; a caller passing a directory or a typo then contributes no edges and the graph search reports the file loads clean`);
  if (sourceCache.has(at)) return sourceCache.get(at);
  const text = readFileSync(at, "utf8");
  const specs = [];
  for (const m of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["'](\.[^"']+)["']/g)) {
    if (RELATIVE.test(m[1])) specs.push(resolve(dirname(at), m[1]));
  }
  const parsed = { specs, eager: text.split("\n").some((line) => MODULE_SCOPE_CALL.test(line)) };
  assert(Array.isArray(parsed.specs) && typeof parsed.eager === "boolean", `sources parsed ${JSON.stringify(at)} into ${JSON.stringify(parsed)}; a malformed edge list drops imports silently, so a file that really does render at import time looks clean`);
  sourceCache.set(at, parsed);
  return parsed;
}

export function loadsStockCli(file) {
  assert(typeof file === "string" && file.length > 0, `loadsStockCli walked from ${JSON.stringify(file)}; an empty value starts the search in the working directory, so an unrelated eager module anywhere in the tree condemns every suite`);
  const stack = [resolve(file)];
  const seen = new Set();
  let hit = false;
  while (stack.length > 0) {
    const next = stack.pop();
    if (seen.has(next)) continue;
    seen.add(next);
    const found = moduleFile(next);
    if (!found) continue;
    let parsed;
    try {
      parsed = sources(found);
    } catch {
      continue;
    }
    if (parsed.eager) {
      hit = true;
      break;
    }
    stack.push(...parsed.specs);
  }
  assert(typeof hit === "boolean", `loadsStockCli decided ${JSON.stringify(hit)} for ${JSON.stringify(file)}; a truthy non-boolean omits every suite the runner hands it while the report names no file`);
  return hit;
}

export function omitStockCli(files, base = REPO_ROOT, skip = STOCK_CLI_SKIP) {
  assert(Array.isArray(files), `omitStockCli split ${JSON.stringify(files)} into kept and omitted, and a non-array has no split that a caller can read`);
  assert(skip === false || (typeof skip === "string" && skip.length > 0), `omitStockCli decided on a skip of ${JSON.stringify(skip)}; anything else is not a reason a reader can act on and is not a clean "nothing to omit" either`);
  const omitted = skip === false ? [] : files.filter((f) => loadsStockCli(join(base, f)));
  return { kept: files.filter((f) => !omitted.includes(f)), omitted };
}

export function stockCliSuites(base, deep = true) {
  assert(typeof base === "string" && base !== "", `stockCliSuites read ${JSON.stringify(base)} for its suite files, and an empty base scans the process cwd`);
  const files = readdirSync(base, { recursive: deep })
    .filter((f) => f.endsWith(".test.mjs") && !f.split("/").includes("node_modules"))
    .sort();
  const kept = stockCliFilter(files, base);
  assert(
    kept.every((f) => f.endsWith(".test.mjs") && !f.includes("node_modules") && !f.startsWith("/")),
    `stockCliSuites handed the runner ${JSON.stringify(kept.find((f) => !f.endsWith(".test.mjs") || f.includes("node_modules") || f.startsWith("/")))}, which is not a base-relative suite file under ${base}`,
  );
  return kept;
}

export function stockCliFilter(files, base = REPO_ROOT) {
  assert(typeof base === "string" && base !== "", `stockCliFilter resolved the suite files against base ${JSON.stringify(base)}; the runner hands it names relative to a glob directory, and an empty base resolves them against the working directory so nothing is found and nothing is ever omitted`);
  const { kept, omitted } = omitStockCli(files, base);
  if (omitted.length > 0) {
    console.warn(`test-parallel: omitted ${omitted.length} suite file(s) — ${STOCK_CLI_SKIP}`);
  }
  assert(kept.length === files.length - omitted.length, `stockCliFilter kept ${kept.length} of ${files.length} files while omitting ${omitted.length}; a count that does not add up means a file was dropped for a reason the report does not name`);
  return kept;
}