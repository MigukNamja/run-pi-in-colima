#!/usr/bin/env node
/**
 * Seam: the security advisories check (#1403 Option (a)) — the data source is
 * GitHub's Dependabot alert list, not `npm audit`. Inside the sandbox the npm
 * advisory POST is refused by the credential proxy, so a prompt-only check has
 * nothing to judge and its "nothing to do" is indistinguishable from a clean
 * tree. GitHub matches the lockfile server-side; this script only reads the
 * answers, refuses a high or critical open alert by number, files one ticket
 * per advisory, and closes the ticket of an alert that is no longer open. The
 * cockpit automation's prompt invokes this and never reimplements the reading.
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
const MARKER = "dependabot-alerts:";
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

function parseAlerts(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  return Array.isArray(parsed) ? parsed : null;
}

function actionable(alerts) {
  return alerts
    .filter((a) => a && SEVERITIES.includes(a.security_advisory?.severity) && a.state === "open")
    .map((a) => ({
      number: String(a.number),
      cve: a.security_advisory?.cve_id ?? "",
      summary: a.security_advisory?.summary ?? "no summary from the advisory database",
      severity: a.security_advisory.severity,
      package: a.dependency?.package?.name ?? "unknown package",
      manifest: a.dependency?.manifest_path ?? "unknown manifest",
      url: a.html_url ?? "",
    }))
    .sort((x, y) => x.number.localeCompare(y.number, "en", { numeric: true }));
}

function titleOf(alert) {
  return `A high-severity dependency advisory is open: ${alert.package} (${alert.cve || alert.severity})`;
}

function bodyOf(alert, repo) {
  return [
    `GitHub's Dependabot alert #${alert.number} is open against \`${repo}\`:`,
    "",
    `- advisory: ${alert.cve || "(no CVE)"} — ${alert.severity}`,
    `- package: \`${alert.package}\` in \`${alert.manifest}\``,
    `- advisory text: ${alert.summary}`,
    alert.url ? `- alert: ${alert.url}` : "",
    "",
    `Upgrade the dependency past the vulnerable range (or drop the path that pulls it in) and push. This script closes the ticket when the alert leaves the open state — it never closes by hand, and it files nothing for a low or moderate alert.`,
    "",
    `${MARKER} ${alert.cve || alert.number}`,
  ].filter(Boolean).join("\n");
}

function existingTicket(opts, root, repo, marker) {
  const listing = gh(opts, root, "issue", "list", "-R", repo, "--state", "all", "--limit", "300", "--json", "number,body");
  if (!listing.ok) return { known: false, broken: true };
  let issues;
  try { issues = JSON.parse(listing.out); } catch { return { known: false, broken: true }; }
  const hit = (Array.isArray(issues) ? issues : []).find((i) => String(i.body ?? "").includes(MARKER) && String(i.body ?? "").includes(marker));
  return hit ? { known: true, number: String(hit.number) } : { known: false, broken: false };
}

function writeTicket(opts, root, repo, alert, marker) {
  const found = existingTicket(opts, root, repo, marker);
  if (found.broken) return "refused";
  if (found.known) return ticketState(opts, root, repo, alert, found.number);

  if (opts.dryRun) { console.log(`dependabot: would file a ticket for ${titleOf(alert)}`); return "filed"; }
  const created = gh(opts, root, "issue", "create", "-R", repo, "--title", titleOf(alert), "--label", "ready-for-agent", "--body", bodyOf(alert, repo));
  if (!created.ok) { console.error(`dependabot: #${alert.number}: ticket create failed — ${created.out.trim()}`); return "refused"; }
  console.log(`dependabot: filed a ticket for #${alert.number} ${alert.package} (${alert.cve || alert.severity})`);
  return "filed";
}

function ticketState(opts, root, repo, alert, ticket) {
  const view = gh(opts, root, "issue", "view", ticket, "-R", repo, "--json", "state");
  if (!view.ok) { console.error(`dependabot: #${alert.number}: the standing ticket's state could not be read — no write, the next run retries`); return "refused"; }
  let state;
  try { state = JSON.parse(view.out).state; } catch { console.error(`dependabot: #${alert.number}: the standing ticket's state was unreadable — the next run retries`); return "refused"; }
  if (state === "OPEN") return "open";
  return reopen(opts, root, repo, ticket) ? "reopened" : "refused";
}

function reopen(opts, root, repo, ticket) {
  if (opts.dryRun) { console.log(`dependabot: would reopen #${ticket} — its advisory is open again`); return true; }
  return gh(opts, root, "issue", "reopen", "-R", repo, ticket).ok;
}

function ticketMarker(body) {
  if (!body.includes(MARKER)) return null;
  return body.split(MARKER)[1]?.trim().split("\n")[0] ?? null;
}

function staleTicket(opts, root, repo, issue, markers) {
  const marker = ticketMarker(String(issue.body ?? ""));
  if (!marker) return "skipped";
  if (markers.includes(marker)) return "kept";
  if (opts.dryRun) {
    console.log(`dependabot: would close #${issue.number} — its advisory is no longer open`);
    return "closed";
  }
  const closed = gh(opts, root, "issue", "close", "-R", repo, String(issue.number), "--reason", "completed", "--comment", `Closed by the advisories check: the advisory (${marker}) is no longer open.`);
  if (closed.ok) console.log(`dependabot: closed #${issue.number} — its advisory (${marker}) is no longer open`);
  return closed.ok ? "closed" : "refused";
}

function closeStaleTickets(opts, root, repo, markers) {
  const listing = gh(opts, root, "issue", "list", "-R", repo, "--state", "open", "--limit", "300", "--json", "number,body");
  if (!listing.ok) return false;
  let issues;
  try { issues = JSON.parse(listing.out); } catch { return false; }
  let ok = true;
  for (const issue of Array.isArray(issues) ? issues : []) if (staleTicket(opts, root, repo, issue, markers) === "refused") ok = false;
  return ok;
}

export function run({ root, opts }) {
  const repo = opts.repo ?? "";
  const listing = gh(opts, root, "api", `repos/${repo}/dependabot/alerts?state=open`, "--paginate");
  if (!listing.ok) { console.error(`dependabot: the alert list could not be read — ${listing.out.trim()}`); return 1; }
  const alerts = parseAlerts(listing.out);
  if (alerts === null) { console.error("dependabot: the alert payload is not a list — refusing to call it clean"); return 1; }
  const open = actionable(alerts);
  const markers = open.map((a) => a.cve || a.number);
  for (const alert of open) if (writeTicket(opts, root, repo, alert, alert.cve || alert.number) === "refused") return 1;
  if (!closeStaleTickets(opts, root, repo, markers)) return 1;
  console.log(`dependabot: ${open.length} high/critical open alert(s), ${alerts.length} alert(s) read in total${opts.dryRun ? " — dry run, no tracker writes" : ""}`);
  return 0;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts === null) process.exit(2);
  const toplevel = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = toplevel.status === 0 ? toplevel.stdout.trim() : process.cwd();
  const repo = opts.repo ?? spawnSync(opts.gh, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: root, encoding: "utf8" }).stdout.trim();
  if (!repo) { console.error("dependabot: no repository — pass --repo OWNER/REPO"); process.exit(2); }
  process.exit(run({ root, opts: { ...opts, repo } }));
}

main();