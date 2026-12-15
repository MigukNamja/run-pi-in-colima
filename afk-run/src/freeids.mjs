#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyPath } from "./diffcovscope.mjs";
import { diffcovFail, gitChecked, lineTexts, Refusal } from "./diffcovdiff.mjs";
import { loadAcorn, parseModule } from "./freeidsparse.mjs";
import { freeIdentifiers } from "./freeidsscope.mjs";

export const PARSER_HINT = "the checker parses with the acorn bundled in node, reached by `node --expose-internals` (no dependency is added): run it as `node --expose-internals afk-run/src/freeids.mjs ...`";

export function judgedModules({ root, head }) {
  assert(typeof root === "string" && root.length > 0, `judgedModules listed ${JSON.stringify(root)} for the judged modules, and runFreeIdsCli hands it the --root it resolved`);
  assert(head === null || typeof head === "string", `judgedModules listed the modules of the revision ${JSON.stringify(head)}, which is neither a treeish nor null for the worktree — runFreeIdsCli passes the --head it parsed through`);
  const list = head === null ? gitChecked(root, ["ls-files", "-c"]) : gitChecked(root, ["ls-tree", "-r", "--name-only", head]);
  return list.split("\n").map((p) => p.trim()).filter((p) => p && classifyPath(p).kind === "mjs");
}

export function findingsOf({ acorn, path, source }) {
  assert(typeof path === "string" && path.length > 0, `findingsOf records every finding under ${JSON.stringify(path)}, and checkTree hands it one path of the judged module list`);
  assert(typeof source === "string", `findingsOf parsed ${typeof source} looking for free identifiers, and checkTree joins the module's own line texts into one string`);
  const found = (() => {
    try {
      return freeIdentifiers(parseModule(acorn, source)).map((f) => ({ path, ...f }));
    } catch (e) {
      return [{ path, name: `<unparsable: ${e?.message ?? e}>`, line: e?.loc?.line ?? 0 }];
    }
  })();
  assert(found.every((f) => typeof f.name === "string" && f.name.length > 0), `findingsOf found the names ${JSON.stringify(found.map((f) => f.name))} in ${path}, and freeIdsVerdict prints each one as the identifier the module never declares`);
  return found;
}

export function checkTree({ acorn, root, head = null }) {
  assert(typeof root === "string" && root.length > 0, `checkTree walked ${JSON.stringify(root)} for free identifiers, and runFreeIdsCli hands it the --root it resolved`);
  const paths = judgedModules({ root, head });
  assert(paths.every((p) => typeof p === "string" && p.endsWith(".mjs")), `checkTree walked ${JSON.stringify(paths)} as the judged modules, and judgedModules keeps only the paths classifyPath answers "mjs" for, so a path outside that set would be counted as checked without being parsed`);
  const findings = paths.flatMap((path) => findingsOf({ acorn, path, source: lineTexts(root, path, head).join("\n") }));
  return { checked: paths.length, findings };
}

export function freeIdsVerdict({ checked, findings }) {
  assert(Number.isInteger(checked) && checked >= 0, `freeIdsVerdict reports a pass over ${JSON.stringify(checked)} judged modules, and checkTree counts the paths it walked`);
  assert(Array.isArray(findings) && findings.every((f) => typeof f?.name === "string" && typeof f?.path === "string"), `freeIdsVerdict was handed the findings ${JSON.stringify(findings?.length)}, and each one names the module and the identifier the refusal tells the operator to import`);
  if (findings.length === 0) {
    return { verdict: "pass", kind: null, checked, findings, detail: `${checked} judged .mjs module${checked === 1 ? "" : "s"} reference no name they neither declare, import nor receive from the runtime` };
  }
  const named = findings.slice(0, 20).map((f) => `${f.path}:${f.line} ${f.name}`).join("; ");
  return {
    verdict: "refuse",
    kind: "freeids",
    checked,
    findings,
    detail: `${findings.length} free identifier${findings.length === 1 ? "" : "s"} in ${checked} judged .mjs modules: ${named}${findings.length > 20 ? "; …" : ""}`,
    repair: "each named identifier is read but never declared, imported or provided by the runtime — a split or extraction left a moved line pointing at a name the new module never imported, and it throws a ReferenceError on the branch that uses it. Import or declare the name in the file named, commit, and the next boundary re-runs the check.",
  };
}

function flagOf(argv, flag) {
  assert(Array.isArray(argv), `flagOf read ${typeof argv} for the flag ${flag}, and runFreeIdsCli hands it the process arguments after the script`);
  assert(typeof flag === "string" && flag.length > 0, `flagOf looked up ${JSON.stringify(flag)} in the arguments, and an empty flag would match the first blank argument and read whatever follows it as a value`);
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

function writeVerdict(path, verdict) {
  assert(typeof path === "string" && path.length > 0, `writeVerdict staged the verdict at ${JSON.stringify(path)}, and runFreeIdsCli writes it only where the operator's --json names`);
  assert(typeof verdict === "object" && verdict !== null, `writeVerdict staged ${typeof verdict} as the verdict, and runFreeIdsCli hands it freeIdsVerdict's answer`);
  mkdirSync(resolve(path, ".."), { recursive: true });
  const staged = `${path}.${process.pid}.tmp`;
  writeFileSync(staged, JSON.stringify(verdict, null, 2) + "\n");
  renameSync(staged, path);
}

export function runFreeIdsCli(argv) {
  assert(Array.isArray(argv), `runFreeIdsCli read ${typeof argv} as the command line, and its entry point hands it the process arguments after the script`);
  const root = flagOf(argv, "--root");
  if (!root) diffcovFail("usage: node --expose-internals freeids.mjs --root <repo> [--head <treeish>] [--json <out>]");
  let acorn;
  try {
    acorn = loadAcorn();
  } catch (e) {
    diffcovFail(`freeids: cannot load a parser — ${PARSER_HINT} (${e?.message ?? e})`);
  }
  const verdict = freeIdsVerdict(checkTree({ acorn, root: resolve(root), head: flagOf(argv, "--head") ?? null }));
  assert(verdict.verdict === "pass" || verdict.verdict === "refuse", `runFreeIdsCli exited on the verdict ${JSON.stringify(verdict.verdict)}, and the status it prints to the boundary is 0 for a pass and 1 for anything else`);
  const jsonPath = flagOf(argv, "--json");
  if (jsonPath) writeVerdict(jsonPath, verdict);
  console.log(JSON.stringify(verdict, null, 2));
  console.error(verdict.verdict === "pass" ? `freeids: pass — ${verdict.detail}` : `freeids: refuse (${verdict.kind}) — ${verdict.detail}\nfreeids: repair — ${verdict.repair}`);
  return verdict.verdict === "pass" ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exit(runFreeIdsCli(process.argv.slice(2)));
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    process.exit(e.code);
  }
}
