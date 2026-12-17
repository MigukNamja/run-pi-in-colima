#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const MARKER = "stranded-branch-check";
const DEAD_STATUSES = new Set(["done", "cancelled"]);
const DEFAULTS = { dryRun: false, thresholdHours: 24, ref: "origin/main", gh: "gh", registry: ".ai/cezar/runs.json", nowMs: null };

const FLAGS = {
  "--dry-run": { takesValue: false, set: (opts) => { opts.dryRun = true; } },
  "--threshold": { takesValue: true, set: (opts, value) => { opts.thresholdHours = Number(value); } },
  "--registry": { takesValue: true, set: (opts, value) => { opts.registry = value; } },
  "--ref": { takesValue: true, set: (opts, value) => { opts.ref = value; } },
  "--gh": { takesValue: true, set: (opts, value) => { opts.gh = value; } },
  "--now": { takesValue: true, set: (opts, value) => { opts.nowMs = Number(value); } },
};

function positiveHours(value) {
  assert(value === null || typeof value === "number", `positiveHours compares ${JSON.stringify(value)} against zero, and a value that is neither a number nor an explicit null answers a comparison by coercion rather than by rejection — a threshold typed as text would read as absent and fall back to the default without saying so`);
  const positive = typeof value === "number" && Number.isFinite(value) && value > 0;
  assert(positive === true || positive === false, `positiveHours settled on ${JSON.stringify(positive)}, and a truthy value that is not a boolean would let the caller branch on something it never checked`);
  return positive;
}

function parseArgs(argv) {
  assert(Array.isArray(argv), `parseArgs reads ${typeof argv} off the command line`);
  const opts = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const flag = FLAGS[a];
    if (flag === undefined) return { error: `stranded: unknown argument ${a}` };
    flag.set(opts, flag.takesValue ? argv[++i] : undefined);
  }
  if (!positiveHours(opts.thresholdHours)) {
    return { error: "stranded: --threshold must be a positive number of hours" };
  }
  assert(typeof opts.registry === "string" && opts.registry !== "", `parseArgs read ${JSON.stringify(opts.registry)} as --registry, and the run registry is resolved against the tree root, where resolve() throws on a missing value before the scan reports anything`);
  if (opts.nowMs !== null && !positiveHours(opts.nowMs)) {
    return { error: `stranded: --now must be a positive epoch in milliseconds, got ${JSON.stringify(argv[argv.indexOf("--now") + 1])}` };
  }
  opts.nowMs ??= Date.now();
  return opts;
}

function git(cwd, words) {
  assert(typeof cwd === "string" && cwd !== "", `git runs in ${JSON.stringify(cwd)}, and an empty cwd runs it in this process's directory instead of the tree being read`);
  assert(Array.isArray(words) && words.length >= 1, `git was called with no subcommand, which prints its usage rather than answering anything`);
  const r = spawnSync("git", words, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trimEnd() : null;
}

function ghCall(cwd, cmd, words) {
  assert(typeof cmd === "string" && cmd !== "", `ghCall runs ${JSON.stringify(cmd)}, and an empty program name fails every tracker write as "the next run retries"`);
  assert(Array.isArray(words) && words.length >= 1, `ghCall builds a ${cmd} call out of ${typeof words}, and a call with no subcommand writes nothing`);
  const r = spawnSync(cmd, words, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trimEnd() : null;
}

function canonicalPath(p) {
  assert(typeof p === "string" && p !== "", `canonicalPath resolves the filesystem identity of ${JSON.stringify(p)}, and an empty path has no identity for the registry containment check to compare`);
  let cursor = p;
  const missing = [];
  for (let depth = 0; depth < 256; depth++) {
    if (existsSync(cursor)) break;
    const parent = dirname(cursor);
    assert(parent !== cursor, `canonicalPath walked ${JSON.stringify(cursor)} to its parent ${JSON.stringify(parent)} and made no progress, so a path with no existing ancestor would spin here forever`);
    missing.unshift(basename(cursor));
    cursor = parent;
    assert(depth < 255, `canonicalPath climbed ${JSON.stringify(p)} past 256 levels without finding an existing ancestor, which no filesystem path reaches`);
  }
  let canonical;
  try {
    canonical = realpathSync(cursor);
  } catch {
    canonical = cursor;
  }
  for (const part of missing) canonical = join(canonical, part);
  assert(typeof canonical === "string" && canonical !== "", `canonicalPath settled ${JSON.stringify(p)} on ${JSON.stringify(canonical)}, and an empty answer would compare the registry against nothing and admit every path`);
  return canonical;
}

function loadRegistry(root, path) {
  assert(typeof path === "string" && path !== "", `loadRegistry reads the run registry from ${JSON.stringify(path)}, and an empty path is the directory this process runs in`);
  const file = resolve(root, path);
  const rootReal = canonicalPath(root);
  const fileReal = canonicalPath(file);
  assert(fileReal.startsWith(`${rootReal}/`), `loadRegistry reads the run registry beside the runs it judges, under ${root}, and ${file} is outside that tree — a --registry pointing elsewhere would decide liveness from a file this run never wrote`);
  try {
    const runs = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(runs) ? runs : null;
  } catch {
    return null;
  }
}

function scanBranch(cwd, ref, branch) {
  assert(typeof branch === "string" && branch !== "", `scanBranch reads ${JSON.stringify(branch)}, and an empty branch makes the tip lookup match every branch that starts with refs/heads/`);
  const log = git(cwd, ["log", "--no-merges", "--format=%H %s", `${ref}..${branch}`]);
  if (log === null) return null;
  const tip = git(cwd, ["for-each-ref", "--format=%(objectname) %(committerdate:unix)", `refs/heads/${branch}`]);
  if (tip === null) return null;
  const [tipSha, tipEpoch] = tip.split(" ");
  const tickets = [];
  for (const m of log.matchAll(/^\S{40} #(\d+):/gm)) {
    if (!tickets.includes(m[1])) tickets.push(m[1]);
  }
  const out = { tipSha: tipSha.slice(0, 7), tipEpoch: Number(tipEpoch), tickets };
  assert(Number.isInteger(out.tipEpoch) && out.tipEpoch > 0, `scanBranch read ${JSON.stringify(tipEpoch)} as the commit time of ${branch}, and an age computed from it is not a number of hours`);
  return out;
}

function classify(runs, branch, ageHours, thresholdHours) {
  assert(Number.isFinite(ageHours), `classify weighs a tip that is ${ageHours}h old against the threshold, and an age that is not a number compares false against every threshold`);
  assert(Number.isFinite(thresholdHours) && thresholdHours > 0, `classify weighs the tip against ${thresholdHours}h, which is not a threshold a branch can be stranded over`);
  const age = ageHours.toFixed(1);
  if (runs === null) {
    return ageHours > thresholdHours
      ? { stranded: true, why: `tip ${age}h old, no run registry to prove liveness` }
      : { stranded: false, why: `no run registry; tip ${age}h old, under the ${thresholdHours}h threshold — treated as in flight` };
  }
  const run = runs.find((r) => r && r.branch === branch);
  if (!run) {
    return ageHours > thresholdHours
      ? { stranded: true, why: `no registry run for the branch; tip ${age}h old, over the ${thresholdHours}h threshold` }
      : { stranded: false, why: `no registry run for the branch; tip ${age}h old, under the ${thresholdHours}h threshold — treated as in flight` };
  }
  if (DEAD_STATUSES.has(run.status)) return { stranded: true, why: `run registry names the run ${run.status}` };
  return { stranded: false, why: `run registry names the run "${run.status ?? "unknown"}" — never name a possibly-alive run` };
}

function handoffBody({ branch, tipSha, idleHours, tickets, why }) {
  assert(typeof branch === "string" && branch !== "", `handoffBody writes the handoff marker for ${JSON.stringify(branch)}, and reportTicket recognises its own comment by that exact marker`);
  assert(Number.isFinite(idleHours), `handoffBody says the branch has been idle for ${idleHours}h, which is not a number a human can weigh`);
  assert(Array.isArray(tickets), `handoffBody lists the tickets the branch carries as ${typeof tickets}, and the reader needs their numbers`);
  return [
    `The stranded-branch check found finished work that never landed:`,
    "",
    `- branch: \`${branch}\``,
    `- tip: \`${tipSha}\``,
    `- idle: ~${idleHours.toFixed(1)}h at detection`,
    `- liveness: ${why}`,
    `- carrying: ${tickets.map((t) => `#${t}:`).join(", ")}`,
    "",
    "The branch is left exactly as it is. Land it (open a PR from it) or discard it deliberately — the ticket stays open because the work never reached `main`, and the queue would otherwise pick it again.",
    "",
    `${MARKER}: ${branch}`,
  ].join("\n");
}

function reportTicket({ root, opts, branch, tipSha, idleHours, tickets, why, ticket }) {
  assert(typeof ticket === "string", `reportTicket asks the tracker about ${typeof ticket}, and the issue number comes out of the commit subject`);
  assert(ticket !== "", `reportTicket asks the tracker about no issue at all, which gh answers for the repository rather than for a ticket`);
  let view = null;
  try {
    const raw = ghCall(root, opts.gh, ["issue", "view", ticket, "--json", "state,comments"]);
    view = raw === null ? null : JSON.parse(raw);
  } catch {
    view = null;
  }
  if (view === null) { console.error(`stranded: #${ticket}: tracker state unavailable — no writes; the next run retries`); return false; }
  if (view.state !== "OPEN") { console.log(`stranded: #${ticket} is ${view.state} — skipped`); return false; }
  const marker = `${MARKER}: ${branch}`;
  if ((view.comments ?? []).some((c) => String(c.body ?? "").includes(marker))) {
    console.log(`stranded: #${ticket} already carries a handoff for ${branch} — not re-commented`);
    return false;
  }
  if (ghCall(root, opts.gh, ["issue", "comment", ticket, "--body", handoffBody({ branch, tipSha, idleHours, tickets, why })]) === null) {
    console.error(`stranded: #${ticket}: handoff comment failed — the next run retries`);
    return false;
  }
  if (ghCall(root, opts.gh, ["issue", "edit", ticket, "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]) === null) {
    console.error(`stranded: #${ticket}: relabel failed after the comment — the next run sees the marker and skips the comment, retries nothing`);
  }
  console.log(`stranded: #${ticket} relabeled ready-for-human, one handoff comment posted for ${branch}`);
  return true;
}

function resolveRef(cwd, wanted) {
  assert(typeof cwd === "string" && cwd !== "", `resolveRef looks for ${JSON.stringify(wanted)} in ${JSON.stringify(cwd)}, and an empty cwd is this process's directory rather than the tree`);
  assert(typeof wanted === "string" && wanted !== "", `resolveRef was asked for ${JSON.stringify(wanted)}, and rev-parse --verify --quiet on a missing or empty name answers nothing, so the scan would silently fall back to main and never look for the ref the run asked for`);
  if (git(cwd, ["rev-parse", "--verify", "--quiet", wanted]) !== null) return wanted;
  return git(cwd, ["rev-parse", "--verify", "--quiet", "main"]) !== null ? "main" : null;
}

function reportBranch({ root, opts, ref, branch, runs, now }) {
  assert(typeof opts === "object", `reportBranch reads the threshold and the tracker command out of ${typeof opts}`);
  assert(Number.isFinite(now), `reportBranch measures the branch's idle time against ${now}, and an age computed from it is not a number of hours`);
  const info = scanBranch(root, ref, branch);
  if (info === null || info.tickets.length === 0) return false;
  const idleHours = Math.max(0, (now - info.tipEpoch * 1000) / 3600000);
  const verdict = classify(runs, branch, idleHours, opts.thresholdHours);
  if (!verdict.stranded) return false;
  const head = `stranded: ${branch} tip ${info.tipSha} idle ${idleHours.toFixed(1)}h carrying ${info.tickets.map((t) => `#${t}`).join(" ")} (${verdict.why})`;
  if (opts.dryRun) {
    console.log(`${head} — would relabel ready-for-human and post one handoff comment per ticket`);
    return true;
  }
  console.log(head);
  for (const ticket of info.tickets) reportTicket({ root, opts, branch, tipSha: info.tipSha, idleHours, tickets: info.tickets, why: verdict.why, ticket });
  return true;
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error !== undefined) { console.error(parsed.error); process.exit(2); }
  const opts = parsed;
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  if (root === null) { console.error("stranded: not inside a git work tree"); process.exit(2); }
  const ref = resolveRef(root, opts.ref);
  if (ref === null) { console.error(`stranded: cannot resolve ref ${opts.ref}`); process.exit(2); }
  const branches = (git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads/cez/"]) ?? "").split("\n").filter(Boolean);
  const registryPath = resolve(root, opts.registry);
  const runs = loadRegistry(root, registryPath);
  if (runs === null) console.error(`stranded: no run registry at ${registryPath} — liveness cannot be determined; the age threshold alone decides`);
  const now = opts.nowMs;
  let found = 0;
  for (const branch of branches) {
    assert(branch !== "", `main walked an empty branch name out of for-each-ref, and every lookup under it would run against refs/heads/ with no branch in it`);
    if (reportBranch({ root, opts, ref, branch, runs, now })) found++;
  }
  assert(found >= 0 && found <= branches.length, `main reported ${found} stranded branches out of the ${branches.length} it looked at, so one was counted twice or skipped`);
  console.log(`stranded: done — ${found} stranded branch(es)${opts.dryRun ? ", dry run: no writes" : ""}`);
}

main();
