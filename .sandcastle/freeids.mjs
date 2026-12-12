#!/usr/bin/env node
import { mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyPath } from "./diffcovscope.mjs";
import { fail, gitOut, lineTexts } from "./diffcovdiff.mjs";
import { loadAcorn, parseModule } from "./freeidsparse.mjs";
import { freeIdentifiers } from "./freeidsscope.mjs";

export const PARSER_HINT = "the checker parses with the acorn bundled in node, reached by `node --expose-internals` (no dependency is added): run it as `node --expose-internals afk-run/src/freeids.mjs ...`";

export function judgedModules({ root, head }) {
  const list = head === null ? gitOut(root, ["ls-files", "-c"]) : gitOut(root, ["ls-tree", "-r", "--name-only", head]);
  return list.split("\n").map((p) => p.trim()).filter((p) => p && classifyPath(p).kind === "mjs");
}

export function findingsOf({ acorn, path, source }) {
  try {
    return freeIdentifiers(parseModule(acorn, source)).map((f) => ({ path, ...f }));
  } catch (e) {
    return [{ path, name: `<unparsable: ${e?.message ?? e}>`, line: e?.loc?.line ?? 0 }];
  }
}

export function checkTree({ acorn, root, head = null }) {
  const paths = judgedModules({ root, head });
  const findings = paths.flatMap((path) => findingsOf({ acorn, path, source: lineTexts(root, path, head).join("\n") }));
  return { checked: paths.length, findings };
}

export function freeIdsVerdict({ checked, findings }) {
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
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

function writeVerdict(path, verdict) {
  mkdirSync(resolve(path, ".."), { recursive: true });
  const staged = `${path}.${process.pid}.tmp`;
  writeFileSync(staged, JSON.stringify(verdict, null, 2) + "\n");
  renameSync(staged, path);
}

export function runCli(argv) {
  const root = flagOf(argv, "--root");
  if (!root) fail("usage: node --expose-internals freeids.mjs --root <repo> [--head <treeish>] [--json <out>]");
  let acorn;
  try {
    acorn = loadAcorn();
  } catch (e) {
    fail(`freeids: cannot load a parser — ${PARSER_HINT} (${e?.message ?? e})`);
  }
  const verdict = freeIdsVerdict(checkTree({ acorn, root: resolve(root), head: flagOf(argv, "--head") ?? null }));
  const jsonPath = flagOf(argv, "--json");
  if (jsonPath) writeVerdict(jsonPath, verdict);
  console.log(JSON.stringify(verdict, null, 2));
  console.error(verdict.verdict === "pass" ? `freeids: pass — ${verdict.detail}` : `freeids: refuse (${verdict.kind}) — ${verdict.detail}\nfreeids: repair — ${verdict.repair}`);
  process.exit(verdict.verdict === "pass" ? 0 : 1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
