/**
 * The pre-night landing notice (#676): which of tonight's queued
 * tickets declare a scope a human has to land. Advisory by construction —
 * every failure arm is silence and exit 0, because AFK mode has nobody at the
 * terminal to answer. Exit 2 is the CLI's own bad usage, never a verdict.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { classifyPath } from "./diffcov.mjs";
import { afkKnobs } from "./afkq/afkq-settings.mjs";
import { fitLines } from "./afkq/afkq-consoleline.mjs";
import { lockedSet, refusalOf, scopeParts } from "./afkq/afkq-scopeguard.mjs";

export const NOTICE_PREFIX = "==> AFK landings: ";

const GLOB = /[*?[\]]/;

const usage = () => {
  const text = "usage: node scopenotice.mjs [--root <repo>] [--gh <path>] [--timeout <secs>]\n" +
    "       lists the open ready-for-agent queue once and prints the tickets whose declared scope needs a human landing (advisory, exit 0 either way)";
  assert(text.length > 0, `usage prints ${JSON.stringify(text)} whenever the command line does not parse, and a blank usage is a refusal the operator has nothing to act on`);
  const unnamed = [...VALUE_FLAGS.keys()].filter((f) => !text.includes(f));
  assert(unnamed.length === 0, `usage does not name ${JSON.stringify(unnamed)}, which opts parses off the command line — an operator reading it is never told those flags exist`);
  return text;
};

export function scopeBlockFromBody(body) {
  assert(typeof body === "string" || body === undefined || body === null, `scopeBlockFromBody looked for a scope block in ${JSON.stringify(body)}, and declaredFor reads it off a gh issue whose body may be absent`);
  const paths = scopeParts(body)?.paths ?? null;
  assert(paths === null || Array.isArray(paths), `scopeBlockFromBody answered ${JSON.stringify(paths)} as the ticket's declared scope, and classifyDeclared walks that list path by path`);
  return paths;
}

export function classifyDeclared(paths) {
  assert(Array.isArray(paths), `classifyDeclared sorted ${typeof paths} declared paths into what a human has to land, and scopeBlockFromBody answers either null — which declaredFor skips — or a list`);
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
  const buckets = { untraceable, exempt, globs };
  assert(buckets.globs.every((p) => GLOB.test(p)), `classifyDeclared put ${JSON.stringify(buckets.globs)} in the glob bucket, and landingsLines prints those as patterns the operator must make literal — a literal path there would be told to be rewritten for no reason`);
  return buckets;
}

function declaredFor(issues) {
  assert(Array.isArray(issues), `declaredFor read the declared scope off ${typeof issues} queued tickets, and landingsLines hands it the queue listQueueIssues answered`);
  assert(issues.every((i) => Number.isInteger(i?.number)), `declaredFor labelled its notices with the issue numbers ${JSON.stringify(issues?.map((i) => i?.number))}, and the gh queue answers a number per issue — a line without one names no ticket`);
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
  assert(Array.isArray(issues), `overlapLines matched ${typeof issues} queued tickets against the lock, and landingsLines hands it the queue listQueueIssues answered`);
  assert(typeof root === "string" && root.length > 0, `overlapLines read the lock out of ${JSON.stringify(root)}, and landingsLines only reaches it when the options carry a --root, which defaults to the working directory`);
  const locked = lockedSet(root, {
    write(line) {
      assert(typeof line === "string" && line.length > 0, `the lock sink was handed ${JSON.stringify(line)} as the notice lockedSet prints when the human-only set is unreadable, and overlapLines drops it because the pre-night listing prints a banner of its own for every line it keeps`);
      assert(line.startsWith("AFK queue: "), `the lock sink was handed ${JSON.stringify(line)} without the queue's own prefix, and a line this listing discards that does not carry it is a line some other writer expects back`);
    },
  });
  if (locked === null) return [];
  const lines = [];
  for (const issue of issues) {
    let refusal;
    try {
      refusal = refusalOf(issue.body, locked);
    } catch (e) {
      lines.push(...fitLines(`${NOTICE_PREFIX}#${issue.number} the night will skip it: its scope judgment failed (${e?.message ?? e})`));
      continue;
    }
    if (refusal === null) continue;
    lines.push(...fitLines(`${NOTICE_PREFIX}#${issue.number} the night will refuse it: ${[...refusal.overlap, ...refusal.errors].join("; ")}`));
  }
  assert(lines.every((l) => l.startsWith(NOTICE_PREFIX) || l.startsWith("    ")), `overlapLines produced ${JSON.stringify(lines)} for the notice, and fitLines answers the banner line or its four-space relay — anything else is a second banner where main prints one notice per line`);
  return lines;
}

export function landingsLines(issues, humanOnly = true, root = null) {
  if (!Array.isArray(issues) || issues.length === 0) return [];
  assert(typeof humanOnly === "boolean", `landingsLines printed ${JSON.stringify(humanOnly)} as the human-only switch, and main reads it from the AFK_HUMAN_ONLY setting, which answers a boolean`);
  const { needsHuman: declaredHuman, globs } = declaredFor(issues);
  assert(globs.every((g) => g.startsWith("#")), `landingsLines printed ${JSON.stringify(globs)} as the tickets whose declared scope is a glob, and a glob line without its issue number tells the operator to rewrite a scope on a ticket they are never told to look at`);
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
  assert(typeof ghBin === "string" && ghBin.length > 0, `listQueueIssues ran ${JSON.stringify(ghBin)} to read the queue, and opts fills ghBin from the --gh flag or the default`);
  assert(Number.isFinite(timeoutSec) && timeoutSec > 0, `listQueueIssues gave gh ${timeoutSec * 1000} ms to answer, and a timeout that is not a positive number waits forever or not at all in an AFK night with nobody at the terminal`);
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
  assert(Array.isArray(argv) && Number.isInteger(i) && i >= 0, `readValue read the value of ${JSON.stringify(key)} at argument ${i} of ${typeof argv}, and opts walks the command line it was handed`);
  assert([...VALUE_FLAGS.values()].includes(key), `readValue read a value for ${JSON.stringify(key)}, which is not one of the option fields VALUE_FLAGS answers — a name outside those four would be written into the options where nothing reads it`);
  const value = argv[i];
  if (value === undefined) return null;
  return key === "timeoutSec" ? Number(value) : value;
}

function opts(argv) {
  assert(Array.isArray(argv), `opts read ${typeof argv} as the command line, and main hands it the process arguments after the script`);
  const out = { root: ".", ghBin: "gh", timeoutSec: 10, help: false };
  assert([...VALUE_FLAGS.values()].every((k) => Object.hasOwn(out, k)), `opts fills ${JSON.stringify([...VALUE_FLAGS.values()])} from the command line and starts them all at a default, and a flag whose key is not one of those four would be written under a name nothing reads`);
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
  assert(Array.isArray(argv), `main read ${typeof argv} as the command line, and its entry point hands it the process arguments after the script`);
  assert(typeof out?.write === "function" && typeof errOut?.write === "function", `main wrote its usage and its notice to ${typeof out} and ${typeof errOut}, and both are the sinks the caller passes so the tests can read what the operator would have seen`);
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
  for (const line of landingsLines(issues ?? [], afkKnobs().humanOnly.on, parsed.root)) out.write(`${line}\n`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
