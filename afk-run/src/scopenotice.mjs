/**
 * The pre-night landing notice (#676): which of tonight's queued
 * tickets declare a scope a human has to land. Advisory by construction —
 * every failure arm is silence and exit 0, because AFK mode has nobody at the
 * terminal to answer. Exit 2 is the CLI's own bad usage, never a verdict.
 */

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { classifyPath } from "./diffcov.mjs";
import { humanOnlySetting } from "./afkq/afkq-settings.mjs";
import { fitLines } from "./afkq/afkq-consoleline.mjs";
import { lockedSet, refusalOf, scopeParts } from "./afkq/afkq-scopeguard.mjs";

export const NOTICE_PREFIX = "==> AFK landings: ";

const GLOB = /[*?[\]]/;

const usage = () =>
  "usage: node scopenotice.mjs [--root <repo>] [--gh <path>] [--timeout <secs>]\n" +
  "       lists the open ready-for-agent queue once and prints the tickets whose declared scope needs a human landing (advisory, exit 0 either way)";

export function scopeBlockFromBody(body) {
  return scopeParts(body)?.paths ?? null;
}

export function classifyDeclared(paths) {
  const untraceable = [];
  const exempt = [];
  const globs = [];
  for (const path of paths) {
    if (GLOB.test(path)) {
      globs.push(path);
      continue;
    }
    const { kind } = classifyPath(path);
    if (kind === "shell") untraceable.push(path);
    else if (kind === "exempt-shell") exempt.push(path);
  }
  return { untraceable, exempt, globs };
}

function declaredFor(issues) {
  const needsHuman = [];
  const globs = [];
  for (const issue of issues) {
    const paths = scopeBlockFromBody(issue.body);
    if (paths === null) continue;
    const { untraceable, globs: issueGlobs } = classifyDeclared(paths);
    if (untraceable.length > 0) needsHuman.push(`#${issue.number} ${untraceable.join(", ")}`);
    for (const path of issueGlobs) globs.push(`#${issue.number} ${path}`);
  }
  return { needsHuman, globs };
}

function overlapLines(issues, root) {
  const locked = lockedSet(root, { write() {} });
  if (locked === null) return [];
  const lines = [];
  for (const issue of issues) {
    const refusal = refusalOf(issue.body, locked);
    if (refusal === null) continue;
    lines.push(...fitLines(`${NOTICE_PREFIX}#${issue.number} the night will refuse it: ${[...refusal.overlap, ...refusal.errors].join("; ")}`));
  }
  return lines;
}

export function landingsLines(issues, humanOnly = true, root = null) {
  if (!Array.isArray(issues) || issues.length === 0) return [];
  const { needsHuman: declaredHuman, globs } = declaredFor(issues);
  const needsHuman = humanOnly ? declaredHuman : [];
  const lines = [];
  if (needsHuman.length > 0) {
    lines.push(`${NOTICE_PREFIX}${needsHuman.length} of ${issues.length} queued tickets need a human to land them`);
    for (const entry of needsHuman) lines.push(...fitLines(`${NOTICE_PREFIX}${entry}`));
    lines.push(`${NOTICE_PREFIX}the night works them; the exit files a ready-for-human bug`);
  }
  if (globs.length > 0) {
    for (const glob of globs) lines.push(...fitLines(`${NOTICE_PREFIX}${glob} is a glob; declare literal paths`));
  }
  if (humanOnly && root !== null) lines.push(...overlapLines(issues, root));
  return lines;
}

export function listQueueIssues({ root = ".", ghBin = "gh", timeoutSec = 10, spawn = spawnSync } = {}) {
  let r;
  try {
    r = spawn(
      ghBin,
      ["issue", "list", "--state", "open", "--label", "ready-for-agent", "--limit", "100", "--json", "number,title,body"],
      { cwd: root, encoding: "utf8", timeout: timeoutSec * 1000 },
    );
  } catch {
    return null;
  }
  if (r?.status !== 0 || typeof r?.stdout !== "string") return null;
  try {
    const parsed = JSON.parse(r.stdout);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const VALUE_FLAGS = new Map([
  ["--root", "root"],
  ["--gh", "ghBin"],
  ["--timeout", "timeoutSec"],
]);
const HELP_FLAGS = new Set(["--help", "-h"]);

function readValue(argv, i, key) {
  const value = argv[i];
  if (value === undefined) return null;
  return key === "timeoutSec" ? Number(value) : value;
}

function opts(argv) {
  const out = { root: ".", ghBin: "gh", timeoutSec: 10, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (HELP_FLAGS.has(flag)) {
      out.help = true;
      continue;
    }
    const key = VALUE_FLAGS.get(flag);
    if (key === undefined) return null;
    const value = readValue(argv, i + 1, key);
    if (value === null) return null;
    out[key] = value;
    i += 1;
  }
  if (!Number.isFinite(out.timeoutSec) || out.timeoutSec <= 0) return null;
  return out;
}

export function main(argv = process.argv.slice(2), out = process.stdout, errOut = process.stderr) {
  const parsed = opts(argv);
  if (parsed === null) {
    errOut.write(`${usage()}\n`);
    return 2;
  }
  if (parsed.help) {
    out.write(`${usage()}\n`);
    return 0;
  }
  const issues = listQueueIssues(parsed);
  for (const line of landingsLines(issues ?? [], humanOnlySetting(process.env.AFK_HUMAN_ONLY).on, parsed.root)) out.write(`${line}\n`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
