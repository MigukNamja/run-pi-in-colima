#!/usr/bin/env node
/**
 * Seam: the security advisories check (#1403 Option (a)) — the data source is
 * GitHub's Dependabot alert list, not `npm audit`. Inside the sandbox the npm
 * advisory POST is refused by the credential proxy, so a prompt-only check has
 * nothing to judge and its "nothing to do" is indistinguishable from a clean
 * tree. GitHub matches the lockfile server-side; this script only reads the
 * answers, files one ticket per high or critical advisory, and closes a
 * ticket only on a positively-read settled alert (fixed, dismissed or
 * auto_dismissed — the API's three non-open states). The cockpit
 * automation's prompt invokes this and never reimplements the reading.
 *
 * Every read is a search or a paginated REST list with no row cap: a marker
 * ticket past the first page is still the same ticket, and `--slurp` keeps a
 * multi-page payload one array instead of concatenated ones no parser accepts.
 *
 * Interface:
 *   node .github/scripts/dependabot-alerts.mjs [--dry-run] [--repo OWNER/REPO] [--gh BINARY]
 *   0 — every open alert read and every ticket written (or, --dry-run, would be)
 *   1 — a refusal: no data at all, an unreadable payload, or a tracker write
 *       that failed. An empty alert list is data, never a refusal.
 *   2 — usage
 */
import { spawnSync } from "node:child_process";

const SEVERITIES = ["high", "critical"];
const SETTLED_STATES = ["fixed", "dismissed", "auto_dismissed"];
const MARKER = "dependabot-alerts:";
const PER_PAGE = 100;
const DEFAULTS = { dryRun: false, repo: null, gh: "gh" };

export function parseArgs(argv) {
  const opts = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--repo") opts.repo = argv[++i] || null;
    else if (a === "--gh") opts.gh = argv[++i] || "gh";
    else { console.error(`dependabot: unknown argument ${a}`); return null; }
  }
  return opts;
}

function gh(opts, root, ...args) {
  const r = spawnSync(opts.gh, args, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? { ok: true, out: r.stdout } : { ok: false, out: r.stderr };
}

function parseList(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

function searchIssues(opts, root, repo, query) {
  const listing = gh(opts, root, "api", `search/issues?q=${encodeURIComponent(query)}`, "--paginate", "--slurp");
  if (!listing.ok) return { ok: false };
  const pages = parseList(listing.out);
  if (pages === null || !pages.every((p) => p && Array.isArray(p.items ?? p))) return { ok: false };
  return { ok: true, items: pages.flatMap((p) => p.items ?? p) };
}

function actionable(alerts) {
  return alerts
    .filter((a) => a && SEVERITIES.includes(a.security_advisory?.severity) && a.state === "open")
    .map((a) => ({
      number: String(a.number),
      cve: a.security_advisory?.cve_id ?? "",
      ghsa: a.security_advisory?.ghsa_id ?? "",
      summary: a.security_advisory?.summary ?? "no summary from the advisory database",
      severity: a.security_advisory.severity,
      package: a.dependency?.package?.name ?? "unknown package",
      manifest: a.dependency?.manifest_path ?? "unknown manifest",
      url: a.html_url ?? "",
    }))
    .sort((x, y) => x.number.localeCompare(y.number, "en", { numeric: true }));
}

const idOf = (alert) => `${alert.number}:${alert.cve || alert.ghsa || "no-advisory-id"}`;

function titleOf(alert) {
  return `A high-severity dependency advisory is open: ${alert.package} (${idOf(alert)})`;
}

function bodyOf(alert, repo) {
  const lines = [
    `GitHub's Dependabot alert #${alert.number} is open against \`${repo}\`:`,
    "",
    `- advisory: ${idOf(alert)} — ${alert.severity}`,
    `- package: \`${alert.package}\` in \`${alert.manifest}\``,
    `- advisory text: ${alert.summary}`,
    alert.url ? `- alert: ${alert.url}` : "",
    "",
    "Upgrade the dependency past the vulnerable range, or drop the path that pulls it in, and push. This check closes the ticket when the alert reads fixed, dismissed or auto-dismissed — never by hand, and it files nothing for a low or moderate alert.",
    "",
    `${MARKER} ${idOf(alert)}`,
  ];
  return lines.filter((line) => line !== "").join("\n");
}

function existingTicket(opts, root, repo, marker) {
  const found = searchIssues(opts, root, repo, `repo:${repo} type:issue "${MARKER}" in:body`);
  if (!found.ok) return { known: false, broken: true };
  const hits = found.items.filter((i) => String(i.body ?? "").includes(`${MARKER} ${marker}`));
  const hit = hits.find((i) => String(i.state).toUpperCase() === "OPEN") ?? hits[hits.length - 1];
  return hit ? { known: true, number: String(hit.number) } : { known: false, broken: false };
}

function ticketState(opts, root, repo, alert, ticket) {
  const view = gh(opts, root, "issue", "view", ticket, "-R", repo, "--json", "state");
  if (!view.ok) { console.error(`dependabot: #${alert.number}: the standing ticket's state could not be read — no write, the next run retries`); return "refused"; }
  let state;
  try { state = JSON.parse(view.out).state; } catch { console.error(`dependabot: #${alert.number}: the standing ticket's state was unreadable — the next run retries`); return "refused"; }
  if (state === "OPEN") return "open";
  return reopen(opts, root, repo, ticket) ? "reopened" : "refused";
}

function writeTicket(opts, root, repo, alert, marker) {
  const found = existingTicket(opts, root, repo, marker);
  if (found.broken) return "refused";
  if (found.known) return ticketState(opts, root, repo, alert, found.number);
  if (opts.dryRun) { console.log(`dependabot: would file a ticket for ${titleOf(alert)}`); return "filed"; }
  const created = gh(opts, root, "issue", "create", "-R", repo, "--title", titleOf(alert), "--label", "ready-for-agent", "--body", bodyOf(alert, repo));
  if (!created.ok) { console.error(`dependabot: #${alert.number}: ticket create failed — ${created.out.trim()}`); return "refused"; }
  console.log(`dependabot: filed a ticket for #${alert.number} ${alert.package} (${idOf(alert)})`);
  return "filed";
}

function reopen(opts, root, repo, ticket) {
  if (opts.dryRun) { console.log(`dependabot: would reopen #${ticket} — its advisory is open again`); return true; }
  return gh(opts, root, "issue", "reopen", "-R", repo, ticket).ok;
}

function ticketMarker(body) {
  if (!body.includes(MARKER)) return null;
  return body.split(MARKER)[1]?.trim().split("\n")[0] ?? null;
}

function settledAlert(opts, root, repo, number) {
  const read = gh(opts, root, "api", `repos/${repo}/dependabot/alerts/${number}`);
  if (!read.ok) return "unknown";
  let parsed;
  try { parsed = JSON.parse(read.out); } catch { return "unknown"; }
  return SETTLED_STATES.includes(parsed?.state) ? "yes" : "no";
}

function staleTicket(opts, root, repo, issue, alerts) {
  const marker = ticketMarker(String(issue.body ?? ""));
  if (!marker) return "skipped";
  if (alerts.map(idOf).includes(marker)) return "kept";
  const alert = Number(marker.split(":")[0]);
  if (!Number.isInteger(alert) || settledAlert(opts, root, repo, alert) !== "yes") return "kept";
  if (opts.dryRun) { console.log(`dependabot: would close #${issue.number} — alert #${alert} reads settled`); return "closed"; }
  const closed = gh(opts, root, "issue", "close", "-R", repo, String(issue.number), "--reason", "completed", "--comment", `Closed by the advisories check: alert #${alert} reads settled.`);
  if (closed.ok) console.log(`dependabot: closed #${issue.number} — alert #${alert} reads settled`);
  return closed.ok ? "closed" : "refused";
}

function closeStaleTickets(opts, root, repo, alerts) {
  const found = searchIssues(opts, root, repo, `repo:${repo} type:issue state:open "${MARKER}" in:body`);
  if (!found.ok) return false;
  let ok = true;
  for (const issue of found.items) if (staleTicket(opts, root, repo, issue, alerts) === "refused") ok = false;
  return ok;
}

export function run({ root, opts }) {
  const repo = opts.repo ?? "";
  const listing = gh(opts, root, "api", `repos/${repo}/dependabot/alerts?state=open`, "--paginate", "--slurp");
  if (!listing.ok) { console.error(`dependabot: the alert list could not be read — ${listing.out.trim()}`); return 1; }
  const pages = parseList(listing.out);
  if (pages === null || !pages.every(Array.isArray)) { console.error("dependabot: the alert payload is not a list — refusing to call it clean"); return 1; }
  const alerts = pages.flat();
  const open = actionable(alerts);
  for (const alert of open) if (writeTicket(opts, root, repo, alert, idOf(alert)) === "refused") return 1;
  if (!closeStaleTickets(opts, root, repo, alerts)) return 1;
  console.log(`dependabot: ${open.length} high/critical open alert(s), ${alerts.length} alert(s) read in total${opts.dryRun ? " — dry run, no tracker writes" : ""}`);
  return 0;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts === null) process.exit(2);
  const toplevel = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = toplevel.status === 0 ? toplevel.stdout.trim() : process.cwd();
  const resolved = opts.repo ?? spawnSync(opts.gh, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: root, encoding: "utf8" }).stdout.trim();
  if (!resolved) { console.error("dependabot: no repository — pass --repo OWNER/REPO"); process.exit(2); }
  process.exit(run({ root, opts: { ...opts, repo: resolved } }));
}

main();