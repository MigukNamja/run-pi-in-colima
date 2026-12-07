#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_REL = ".github/scripts/agents-budget.json";

export const chars = (text) => [...text].length;

export function loadBudget(text) {
  const parsed = JSON.parse(text);
  if (!Number.isInteger(parsed.cap) || parsed.cap <= 0 || typeof parsed.file !== "string") {
    throw new Error(`${DATA_REL} needs an integer cap and a file`);
  }
  return parsed;
}

export function judge({ budget, measured, baseCap }) {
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
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { status: r.status, out: r.stdout ?? "" };
}

export function baseCapOf(root, base) {
  const known = git(["rev-parse", "--verify", "-q", `${base}^{commit}`], root);
  if (known.status !== 0) throw new Error(`base ref ${base} does not resolve — a ratchet that cannot compare is a refusal, never a skip`);
  const shown = git(["show", `${base}:${DATA_REL}`], root);
  return shown.status === 0 ? loadBudget(shown.out).cap : null;
}

export function run(root, base) {
  const budget = loadBudget(readFileSync(join(root, DATA_REL), "utf8"));
  const measured = chars(readFileSync(join(root, budget.file), "utf8"));
  return { budget, measured, findings: judge({ budget, measured, baseCap: baseCapOf(root, base) }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const root = process.env.AGENTSBUDGET_ROOT ?? join(HERE, "..", "..");
    const { budget, measured, findings } = run(root, process.env.VERIFY_BASE ?? "origin/main");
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
