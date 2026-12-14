#!/usr/bin/env node
/**
 * Seam: the flaky-ledger reader (#1576). A test file that fails in the shards
 * but passes alone is appended to the flaky ledger and otherwise forgotten; this
 * reads the ledger, and for each file seen THRESHOLD or more times inside the
 * last WINDOW_DAYS days files one needs-triage ticket, or comments on the open
 * one already carrying that file's `flaky-ledger: <file>` marker.
 *
 * Interface:
 *   node .github/scripts/flaky-ledger-report.mjs [--dry-run] [--repo OWNER/REPO] [--ledger PATH] [--gh BINARY]
 *   0 — the ledger read (a missing ledger is empty) and every write made (or, --dry-run, announced)
 *   1 — a tracker read or write failed
 *   2 — usage
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const THRESHOLD = 3;
const WINDOW_DAYS = 14;
const MARKER = "flaky-ledger:";

export function parseLedgerArgs(argv) {
  assert(Array.isArray(argv), `parseLedgerArgs reads ${typeof argv}, and its only caller hands it process.argv.slice(2), which is always an array`);
  assert(argv.every((a) => typeof a === "string"), `parseLedgerArgs switched on ${JSON.stringify(argv.find((a) => typeof a !== "string"))}, and a non-string argument is not one this reader knows`);
  const opts = { dryRun: false, repo: null, ledger: null, gh: "gh" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--repo") opts.repo = argv[++i] || null;
    else if (a === "--ledger") opts.ledger = argv[++i] || null;
    else if (a === "--gh") opts.gh = argv[++i] || "gh";
    else { console.error(`flaky-ledger: unknown argument ${a}`); return null; }
  }
  return opts;
}

export function recentCounts(text, now = new Date()) {
  assert(typeof text === "string", `recentCounts parses ${typeof text} as ledger lines, and reportLedger hands it the ledger's text or the empty string when there is no ledger`);
  assert(Number.isFinite(now.getTime()), `recentCounts counts the window back from ${String(now)}, and a date that is not finite puts the floor at NaN, which no timestamp falls below, so every entry would count`);
  const cutoff = new Date(now);
  cutoff.setUTCDate(cutoff.getUTCDate() - WINDOW_DAYS);
  const floor = cutoff.getTime();
  const counts = new Map();
  for (const line of text.split("\n")) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const at = Date.parse(entry?.ts);
    if (entry?.type !== "flaky-test" || typeof entry.test !== "string" || !entry.test) continue;
    if (!Number.isFinite(at) || at < floor) continue;
    const row = counts.get(entry.test) ?? { count: 0, last: 0 };
    counts.set(entry.test, { count: row.count + 1, last: Math.max(row.last, at) });
  }
  return [...counts].filter(([, r]) => r.count >= THRESHOLD).map(([test, r]) => ({ test, ...r })).sort((a, b) => a.test.localeCompare(b.test));
}

function gh(opts, root, words) {
  assert(typeof opts.gh === "string" && opts.gh.length > 0, `gh runs ${JSON.stringify(opts.gh)}, and parseLedgerArgs defaults it to "gh", so a blank binary spawns nothing`);
  assert(Array.isArray(words) && words.every((a) => typeof a === "string" && a.length > 0), `gh ran ${JSON.stringify(words)}, and a blank argument reaches gh as an empty flag rather than the value the caller meant`);
  const r = spawnSync(opts.gh, words, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? { ok: true, out: r.stdout } : { ok: false, out: r.stderr };
}

function openTicket(opts, root, repo, test) {
  assert(typeof test === "string" && test.length > 0, `openTicket searches the body for the marker naming ${JSON.stringify(test)}, and a blank test would match every ticket this marker is on`);
  assert(typeof repo === "string" && repo.length > 0, `openTicket searches ${JSON.stringify(repo)} for the open ticket, and main refuses to run without one, so a blank repo would search whatever repository gh defaults to`);
  const query = `repo:${repo} type:issue state:open "${MARKER} ${test}" in:body`;
  const found = gh(opts, root, ["api", `search/issues?q=${encodeURIComponent(query)}`, "--paginate", "--slurp"]);
  if (!found.ok) return { broken: true };
  let pages;
  try { pages = JSON.parse(found.out); } catch { return { broken: true }; }
  if (!Array.isArray(pages)) return { broken: true };
  const items = pages.flatMap((p) => p?.items ?? p);
  const hit = items.find((i) => String(i?.body ?? "").split("\n").some((l) => l.trim() === `${MARKER} ${test}`));
  return hit ? { number: String(hit.number) } : {};
}

const summary = (row) => {
  assert(typeof row.test === "string" && row.test.length > 0, `summary writes the line for ${JSON.stringify(row.test)}, and it is both the ticket's first line and the marker's subject — a blank test names nothing`);
  assert(Number.isInteger(row.count) && row.count >= THRESHOLD, `summary reports ${JSON.stringify(row.count)} solo passes, and the reader files a ticket only at ${THRESHOLD} or more — a smaller count asks for work the window does not support`);
  return `\`${row.test}\` failed in a suite run and passed alone ${row.count} times in the last ${WINDOW_DAYS} days (latest ${new Date(row.last).toISOString()}).`;
};

function bodyOf(row) {
  assert(typeof row.test === "string" && row.test.length > 0, `bodyOf writes the ticket for ${JSON.stringify(row.test)}, and the marker line at the end names the file the ledger reader looks for`);
  const body = [
    summary(row), "",
    "Each of those is a solo rerun that hid a failure, and a rerun costs time on every run. Find what the test shares with its neighbours (a port, a tmp path, a clock, load) and make it independent; or delete it if it pins nothing.", "",
    "The flaky-ledger reader comments here when the file keeps flaking, and never closes this ticket.", "",
    `${MARKER} ${row.test}`,
  ].join("\n");
  assert(body.endsWith(`${MARKER} ${row.test}`), `bodyOf ended the ticket for ${row.test} with ${JSON.stringify(body.slice(-40))}, and openTicket finds the ticket by that marker line — a body without it files a second ticket for the same file`);
  return body;
}

function report(opts, root, repo, row) {
  assert(typeof repo === "string" && repo.length > 0, `report writes the ticket for ${row?.test} into ${JSON.stringify(repo)}, and a blank repository sends the write wherever gh defaults`);
  assert(typeof row?.test === "string" && row.test.length > 0, `report searched the tracker for ${JSON.stringify(row?.test)}, and every write it makes names the file in its title and body`);
  const found = openTicket(opts, root, repo, row.test);
  if (found.broken) { console.error(`flaky-ledger: ${row.test}: the tracker search failed — no write, the next run retries`); return false; }
  const verb = found.number ? `comment on #${found.number}` : "file a ticket";
  if (opts.dryRun) { console.log(`flaky-ledger: would ${verb} for ${row.test} (${row.count} entries)`); return true; }
  const done = found.number
    ? gh(opts, root, ["issue", "comment", found.number, "-R", repo, "--body", summary(row)])
    : gh(opts, root, ["issue", "create", "-R", repo, "--title", `A test keeps flaking: ${row.test}`, "--label", "needs-triage", "--body", bodyOf(row)]);
  if (!done.ok) { console.error(`flaky-ledger: ${row.test}: ${verb} failed — ${done.out.trim()}`); return false; }
  console.log(`flaky-ledger: ${verb} for ${row.test} (${row.count} entries)`);
  return true;
}

export function reportLedger({ root, opts }) {
  assert(typeof root === "string" && root.length > 0, `reportLedger looks for the ledger under ${JSON.stringify(root)} when the caller names no path, and an empty root would read the process's own directory`);
  assert(typeof opts?.repo === "string" && opts.repo.length > 0, `reportLedger hands ${JSON.stringify(opts?.repo)} to report for every ticket it writes, and a run without a repository writes nowhere`);
  const path = opts.ledger ?? process.env.CEZAR_FLAKY_LEDGER ?? join(root, "tmp", "flaky-ledger.ndjson");
  const rows = recentCounts(existsSync(path) ? readFileSync(path, "utf8") : "");
  let ok = true;
  for (const row of rows) if (!report(opts, root, opts.repo, row)) ok = false;
  console.log(`flaky-ledger: ${rows.length} file(s) at ${THRESHOLD}+ entries in ${WINDOW_DAYS} days${opts.dryRun ? " — dry run, no tracker writes" : ""}`);
  return ok ? 0 : 1;
}

function main() {
  assert(process.argv.length > 0, `main reads ${JSON.stringify(process.argv.slice(2))} off argv, and every node process carries an argv`);
  const opts = parseLedgerArgs(process.argv.slice(2));
  if (opts === null) process.exit(2);
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = top.status === 0 ? top.stdout.trim() : process.cwd();
  assert(root.length > 0, `main took ${JSON.stringify(root)} as the tree, and an empty root would look for the ledger beside the process instead of in the repository`);
  const repo = opts.repo ?? spawnSync(opts.gh, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: root, encoding: "utf8" }).stdout.trim();
  if (!repo) { console.error("flaky-ledger: no repository — pass --repo OWNER/REPO"); process.exit(2); }
  process.exit(reportLedger({ root, opts: { ...opts, repo } }));
}

main();
