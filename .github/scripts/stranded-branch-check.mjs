#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const MARKER = "stranded-branch-check";
const DEAD_STATUSES = new Set(["done", "cancelled"]);
const DEFAULTS = { dryRun: false, thresholdHours: 24, ref: "origin/main", gh: "gh", registry: ".ai/cezar/runs.json" };

function parseArgs(argv) {
  const opts = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--threshold") opts.thresholdHours = Number(argv[++i]);
    else if (a === "--registry") opts.registry = argv[++i];
    else if (a === "--ref") opts.ref = argv[++i];
    else if (a === "--gh") opts.gh = argv[++i];
    else { console.error(`stranded: unknown argument ${a}`); process.exit(2); }
  }
  if (!Number.isFinite(opts.thresholdHours) || opts.thresholdHours <= 0) {
    console.error("stranded: --threshold must be a positive number of hours");
    process.exit(2);
  }
  return opts;
}

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trimEnd() : null;
}

function ghCall(cwd, cmd, ...args) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trimEnd() : null;
}

function loadRegistry(path) {
  try {
    const runs = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(runs) ? runs : null;
  } catch {
    return null;
  }
}

function scanBranch(cwd, ref, branch) {
  const log = git(cwd, "log", "--no-merges", "--format=%H %s", `${ref}..${branch}`);
  if (log === null) return null;
  const tip = git(cwd, "for-each-ref", "--format=%(objectname) %(committerdate:unix)", `refs/heads/${branch}`);
  if (tip === null) return null;
  const [tipSha, tipEpoch] = tip.split(" ");
  const tickets = [];
  for (const line of log.split("\n").filter(Boolean)) {
    const n = /^#(\d+):/.exec(line.slice(41))?.[1];
    if (n && !tickets.includes(n)) tickets.push(n);
  }
  return { tipSha: tipSha.slice(0, 7), tipEpoch: Number(tipEpoch), tickets };
}

function classify(runs, branch, ageHours, thresholdHours) {
  if (runs === null) {
    return ageHours > thresholdHours
      ? { stranded: true, why: `tip ${ageHours.toFixed(1)}h old, no run registry to prove liveness` }
      : { stranded: false, why: `no run registry; tip ${ageHours.toFixed(1)}h old, under the ${thresholdHours}h threshold — treated as in flight` };
  }
  const run = runs.find((r) => r && r.branch === branch);
  if (!run) {
    return ageHours > thresholdHours
      ? { stranded: true, why: `no registry run for the branch; tip ${ageHours.toFixed(1)}h old, over the ${thresholdHours}h threshold` }
      : { stranded: false, why: `no registry run for the branch; tip ${ageHours.toFixed(1)}h old, under the ${thresholdHours}h threshold — treated as in flight` };
  }
  if (DEAD_STATUSES.has(run.status)) return { stranded: true, why: `run registry names the run ${run.status}` };
  return { stranded: false, why: `run registry names the run "${run.status ?? "unknown"}" — never name a possibly-alive run` };
}

function handoffBody({ branch, tipSha, idleHours, tickets, why }) {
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
  const raw = ghCall(root, opts.gh, "issue", "view", ticket, "--json", "state,comments");
  let view = null;
  try { view = raw === null ? null : JSON.parse(raw); } catch { view = null; }
  if (view === null) { console.error(`stranded: #${ticket}: tracker state unavailable — no writes; the next run retries`); return false; }
  if (view.state !== "OPEN") { console.log(`stranded: #${ticket} is ${view.state} — skipped`); return false; }
  const marker = `${MARKER}: ${branch}`;
  if ((view.comments ?? []).some((c) => String(c.body ?? "").includes(marker))) {
    console.log(`stranded: #${ticket} already carries a handoff for ${branch} — not re-commented`);
    return false;
  }
  if (ghCall(root, opts.gh, "issue", "comment", ticket, "--body", handoffBody({ branch, tipSha, idleHours, tickets, why })) === null) {
    console.error(`stranded: #${ticket}: handoff comment failed — the next run retries`);
    return false;
  }
  if (ghCall(root, opts.gh, "issue", "edit", ticket, "--add-label", "ready-for-human", "--remove-label", "ready-for-agent") === null) {
    console.error(`stranded: #${ticket}: relabel failed after the comment — the next run sees the marker and skips the comment, retries nothing`);
  }
  console.log(`stranded: #${ticket} relabeled ready-for-human, one handoff comment posted for ${branch}`);
  return true;
}

function resolveRef(cwd, wanted) {
  if (git(cwd, "rev-parse", "--verify", "--quiet", wanted) !== null) return wanted;
  return git(cwd, "rev-parse", "--verify", "--quiet", "main") !== null ? "main" : null;
}

function reportBranch({ root, opts, ref, branch, runs, now }) {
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
  const opts = parseArgs(process.argv.slice(2));
  const root = git(process.cwd(), "rev-parse", "--show-toplevel");
  if (root === null) { console.error("stranded: not inside a git work tree"); process.exit(2); }
  const ref = resolveRef(root, opts.ref);
  if (ref === null) { console.error(`stranded: cannot resolve ref ${opts.ref}`); process.exit(2); }
  const branches = (git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads/cez/") ?? "").split("\n").filter(Boolean);
  const registryPath = resolve(root, opts.registry);
  const runs = loadRegistry(registryPath);
  if (runs === null) console.error(`stranded: no run registry at ${registryPath} — liveness cannot be determined; the age threshold alone decides`);
  const now = Date.now();
  let found = 0;
  for (const branch of branches) {
    if (reportBranch({ root, opts, ref, branch, runs, now })) found++;
  }
  console.log(`stranded: done — ${found} stranded branch(es)${opts.dryRun ? ", dry run: no writes" : ""}`);
}

main();
