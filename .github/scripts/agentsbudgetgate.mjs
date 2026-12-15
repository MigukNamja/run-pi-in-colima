#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_REL = ".github/scripts/agents-budget.json";

export function loadBudget(text) {
  assert(typeof text === "string", `loadBudget parses ${JSON.stringify(String(text).slice(0, 40))}, and JSON.parse coerces a non-string into source text it did not come from`);
  const parsed = JSON.parse(text);
  assert(typeof parsed === "object" && parsed !== null, `${DATA_REL} parsed into ${JSON.stringify(parsed)}, and a bare null or number is valid JSON but is not a budget`);
  if (!Number.isInteger(parsed.cap) || parsed.cap <= 0 || typeof parsed.file !== "string") {
    throw new Error(`${DATA_REL} needs an integer cap and a file`);
  }
  return parsed;
}

export function judgeBudget({ budget, measured, baseCap }) {
  assert(Number.isInteger(budget.cap) && Number.isInteger(measured), `judgeBudget measures ${JSON.stringify(measured)} chars against the cap ${JSON.stringify(budget.cap)}, and a subtraction of two non-numbers reports an overage that is not one`);
  assert(baseCap === null || Number.isInteger(baseCap), `judgeBudget compares the cap against the base's ${JSON.stringify(baseCap)}, which is either the cap main carried or null when no base resolved`);
  const findings = [];
  if (measured > budget.cap) {
    findings.push(`agentsbudget: ${budget.file} measures ${measured} chars against the ${budget.cap}-char cap — ${measured - budget.cap} over. Trim the file; the cap is never raised to fit it.`);
  }
  if (baseCap !== null && budget.cap > baseCap) {
    findings.push(`agentsbudget: the cap moved ${baseCap} -> ${budget.cap} against the base. The cap only ever shrinks; raising it needs the owner's explicit approval, not this gate.`);
  }
  return findings;
}

function git(args, cwd) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string" && a.length > 0), `git runs ${JSON.stringify(args)}, and an argument that is not a non-empty string reaches spawnSync coerced, so a ref would be read as something else`);
  assert(typeof cwd === "string" && cwd.length > 0, `git runs in ${JSON.stringify(cwd)}, and an empty cwd would read a tree other than the one whose budget this is`);
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { status: r.status, out: r.stdout ?? "" };
}

export function baseCapOf(root, base) {
  assert(typeof base === "string" && base.length > 0, `baseCapOf compares against the ref ${JSON.stringify(base)}, and an empty ref reads this tree's own working copy as if it were the base, so the cap would be compared with itself`);
  const known = git(["rev-parse", "--verify", "-q", `${base}^{commit}`], root);
  if (known.status !== 0) throw new Error(`base ref ${base} does not resolve — a ratchet that cannot compare is a refusal, never a skip`);
  const shown = git(["show", `${base}:${DATA_REL}`], root);
  assert(Number.isInteger(shown.status), `git show for ${base}:${DATA_REL} returned status ${JSON.stringify(shown.status)}, and a null status means git never ran, which must not read as a base that carries no budget file`);
  return shown.status === 0 ? loadBudget(shown.out).cap : null;
}

export function measureAgentsBudget(root, base) {
  assert(typeof root === "string" && root.length > 0, `measureAgentsBudget measures the tree at ${JSON.stringify(root)}, and an empty root would read a file in the process's own directory instead of the tree the cap belongs to`);
  const budget = loadBudget(readFileSync(join(root, DATA_REL), "utf8"));
  assert(budget.file.length > 0 && !isAbsolute(budget.file), `the budget names ${JSON.stringify(budget.file)} as the file to measure, and an empty or absolute path reads something outside the tree the cap caps`);
  const measured = [...readFileSync(join(root, budget.file), "utf8")].length;
  return { budget, measured, findings: judgeBudget({ budget, measured, baseCap: baseCapOf(root, base) }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const root = process.env.AGENTSBUDGET_ROOT ?? join(HERE, "..", "..");
    const { budget, measured, findings } = measureAgentsBudget(root, process.env.VERIFY_BASE ?? "origin/main");
    if (findings.length) {
      process.stderr.write(findings.join("\n") + "\n");
      process.exit(1);
    }
    process.stdout.write(`agentsbudget: ${budget.file} ${measured}/${budget.cap} chars\n`);
  } catch (e) {
    process.stderr.write(`agentsbudget: undecided — ${e.message}\n`);
    process.exit(1);
  }
}
