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
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const SEVERITIES = ["high", "critical"];
const SETTLED_STATES = ["fixed", "dismissed", "auto_dismissed"];
const MARKER = "dependabot-alerts:";
const PER_PAGE = 100;
const DEFAULTS = { dryRun: false, repo: null, gh: "gh" };

export function parseAlertsArgs(argv) {
  assert(Array.isArray(argv), `parseAlertsArgs walks argv by index, and main hands it process.argv.slice(2), which is always an array`);
  const opts = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--repo") opts.repo = argv[++i] || null;
    else if (a === "--gh") opts.gh = argv[++i] || "gh";
    else { console.error(`dependabot: unknown argument ${a}`); return null; }
  }
  assert(opts.gh.length > 0, `the parsed options hand gh() the binary ${JSON.stringify(opts.gh)}, and a spawn of an empty name runs nothing at all`);
  return opts;
}

function gh(opts, root, words) {
  assert(Array.isArray(words) && words.every((a) => typeof a === "string"), `gh spawns ${JSON.stringify(words)}, and spawnSync takes every word as a string, so a null among them throws before the read happens`);
  assert(words.every((a, i) => a !== "-R" || (typeof words[i + 1] === "string" && words[i + 1].length > 0)), `gh is told which repository to read or write with -R ${JSON.stringify(words)}, and a call whose -R names nothing touches whatever repository gh falls back to`);
  const r = spawnSync(opts.gh, words, { cwd: root, encoding: "utf8" });
  return r.status === 0 ? { ok: true, out: r.stdout } : { ok: false, out: r.stderr };
}

function searchIssues(at, query) {
  const { opts, root, repo } = at;
  assert(typeof query === "string" && query.length > 0, `the issue search is sent as ${JSON.stringify(query)}, and an empty query searches every issue on the account instead of this repository's marker tickets`);
  assert(query.startsWith(`repo:${repo}`), `the search ${JSON.stringify(query)} is scoped to ${repo}, and a query naming another repository reads tickets this check never filed`);
  const listing = gh(opts, root, ["api", `search/issues?q=${encodeURIComponent(query)}`, "--paginate", "--slurp"]);
  if (!listing.ok) return { ok: false };
  let pages = null;
  try { pages = JSON.parse(listing.out); } catch { pages = null; }
  if (!Array.isArray(pages) || !pages.every((p) => p && Array.isArray(p.items ?? p))) return { ok: false };
  return { ok: true, items: pages.flatMap((p) => p.items ?? p) };
}

function actionable(alerts) {
  assert(Array.isArray(alerts), `actionable filters ${typeof alerts} for the open high and critical alerts, and anything that is not a list reports none of them and calls the tree clean`);
  const rows = alerts
    .filter((a) => a && SEVERITIES.includes(a.security_advisory?.severity) && a.state === "open")
    .map((a) => {
      const pkg = a.dependency?.package;
      return {
        number: String(a.number),
        cve: a.security_advisory?.cve_id ?? "",
        ghsa: a.security_advisory?.ghsa_id ?? "",
        summary: a.security_advisory?.summary ?? "no summary from the advisory database",
        severity: a.security_advisory.severity,
        package: pkg?.name ?? "unknown package",
        manifest: a.dependency?.manifest_path ?? "unknown manifest",
        url: a.html_url ?? "",
      };
    })
    .sort((x, y) => x.number.localeCompare(y.number, "en", { numeric: true }));
  assert(rows.every((a) => /^[0-9]+$/.test(a.number)), `the ${rows.length} open alert(s) are keyed on ${rows.map((a) => a.number).join(", ") || "nothing"}, and a number that is not digits makes a marker no later run can match`);
  return rows;
}

const idOf = (alert) => {
  assert(/^[0-9]+$/.test(String(alert.number)), `the marker key opens with ${String(alert.number)}, and a settled read asks GitHub for that number as a URL segment, so one that is not digits names no alert`);
  const id = `${alert.number}:${alert.cve || alert.ghsa || "no-advisory-id"}`;
  assert(!id.includes("\n"), `the marker ${JSON.stringify(id)} is the last line of a ticket body, and a newline inside ${JSON.stringify(alert.cve || alert.ghsa)} cuts the key a later run reads back`);
  return id;
};

function titleOf(alert) {
  assert(typeof alert.package === "string" && alert.package.length > 0, `the title names ${JSON.stringify(alert.package)} as the package at risk, and an alert that carries no name leaves the operator a ticket about nothing`);
  const title = `A high-severity dependency advisory is open: ${alert.package} (${idOf(alert)})`;
  assert(!title.includes("\n"), `the title is one word of the create argv — ${JSON.stringify(title)} — and a newline in ${JSON.stringify(alert.package)} splits it across lines`);
  return title;
}

function bodyOf(alert, repo) {
  assert(typeof repo === "string" && repo.length > 0, `the body opens by naming ${JSON.stringify(repo)} as the repository the alert belongs to, and an empty one files a ticket against no repository at all`);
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
  const body = lines.filter((line) => line !== "").join("\n");
  assert(body.endsWith(`${MARKER} ${idOf(alert)}`), `existingTicket recognises this check's own ticket by the marker line ${MARKER} ${idOf(alert)} the body ends on, and a body without it files a second ticket for the same alert`);
  return body;
}

function existingTicket(at, marker) {
  const { opts, root, repo } = at;
  assert(typeof marker === "string" && marker.length > 0, `the search looks for "${MARKER} ${marker}" in a ticket body, and an empty marker matches every ticket this check has ever filed, absorbing this alert into another alert's ticket`);
  const found = searchIssues(at, `repo:${repo} type:issue "${MARKER}" in:body`);
  if (!found.ok) return { known: false, broken: true };
  const hits = found.items.filter((i) => String(i.body ?? "").includes(`${MARKER} ${marker}`));
  const hit = hits.find((i) => String(i.state).toUpperCase() === "OPEN") ?? hits[hits.length - 1];
  assert(hit === undefined || /^[0-9]+$/.test(String(hit.number)), `the standing ticket is #${hit === undefined ? "none" : String(hit.number)}, and its number goes straight to gh issue view, which cannot read a ticket that is not a number`);
  return hit ? { known: true, number: String(hit.number) } : { known: false, broken: false };
}

function ticketState(at, alert, ticket) {
  const { opts, root, repo } = at;
  assert(/^[0-9]+$/.test(String(ticket)), `the state is read from the standing ticket #${ticket}, and that number is the whole of gh issue view's argument`);
  const view = gh(opts, root, ["issue", "view", ticket, "-R", repo, "--json", "state"]);
  if (!view.ok) { console.error(`dependabot: #${alert.number}: the standing ticket's state could not be read — no write, the next run retries`); return "refused"; }
  let state;
  try { state = JSON.parse(view.out).state; } catch { console.error(`dependabot: #${alert.number}: the standing ticket's state was unreadable — the next run retries`); return "refused"; }
  assert(typeof state === "string" && state.length > 0, `the ticket's state reads ${JSON.stringify(state)}, and only "OPEN" is read as live — a payload carrying no state reopens a ticket that is already open`);
  if (state === "OPEN") return "open";
  if (opts.dryRun) { console.log(`dependabot: would reopen #${ticket} — its advisory is open again`); return "reopened"; }
  return gh(opts, root, ["issue", "reopen", "-R", repo, ticket]).ok ? "reopened" : "refused";
}

function writeTicket(at, alert, marker) {
  const { opts, root, repo } = at;
  assert(SEVERITIES.includes(alert.severity), `the ticket is filed for alert ${alert.number} ${alert.package} at severity ${alert.severity}, which actionable() filtered to ${SEVERITIES.join(" and ")}, and a lower one is a ticket this check promises never to file`);
  const found = existingTicket(at, marker);
  if (found.broken) return "refused";
  if (found.known) return ticketState(at, alert, found.number);
  if (opts.dryRun) { console.log(`dependabot: would file a ticket for ${titleOf(alert)}`); return "filed"; }
  const body = bodyOf(alert, repo);
  assert(body.endsWith(`${MARKER} ${marker}`), `the ticket is filed with a body ending on ${MARKER} ${marker}, the marker the next run searches for, and a body ending on anything else is a ticket that run files a second time`);
  const created = gh(opts, root, ["issue", "create", "-R", repo, "--title", titleOf(alert), "--label", "ready-for-agent", "--body", body]);
  if (!created.ok) { console.error(`dependabot: #${alert.number}: ticket create failed — ${created.out.trim()}`); return "refused"; }
  console.log(`dependabot: filed a ticket for #${alert.number} ${alert.package} (${idOf(alert)})`);
  return "filed";
}

function settledAlert(at, number) {
  const { opts, root, repo } = at;
  assert(Number.isInteger(number), `the settled read asks GitHub for alert ${number}, and the URL is built out of that number, so one that is not an integer asks for a row no API route exists for`);
  const read = gh(opts, root, ["api", `repos/${repo}/dependabot/alerts/${number}`]);
  if (!read.ok) return "unknown";
  let parsed;
  try { parsed = JSON.parse(read.out); } catch { return "unknown"; }
  assert(typeof parsed?.state === "string" && parsed.state.length > 0, `alert ${number} answers ${JSON.stringify(String(read.out).slice(0, 40))}, and its state is the only thing this check reads before closing a ticket, so a payload with none is unknown, never settled`);
  return SETTLED_STATES.includes(parsed?.state) ? "yes" : "no";
}

function staleTicket(at, issue, alerts) {
  const { opts, root, repo } = at;
  assert(/^[0-9]+$/.test(String(issue.number)), `the close names ticket #${issue.number}, and that number is the whole of gh issue close's argument`);
  const body = String(issue.body ?? "");
  const marker = (body.split(`${MARKER} `)[1] ?? "").trim().split("\n")[0];
  if (!marker) return "skipped";
  if (alerts.map(idOf).includes(marker)) return "kept";
  const alert = Number(marker.split(":")[0]);
  if (!Number.isInteger(alert) || settledAlert(at, alert) !== "yes") return "kept";
  assert(alert > 0, `ticket #${issue.number} is closed because alert ${alert} reads settled, and an alert number of ${alert} names no alert this check could have filed`);
  if (opts.dryRun) { console.log(`dependabot: would close #${issue.number} — alert #${alert} reads settled`); return "closed"; }
  const closed = gh(opts, root, ["issue", "close", "-R", repo, String(issue.number), "--reason", "completed", "--comment", `Closed by the advisories check: alert #${alert} reads settled.`]);
  if (!closed.ok) return "refused";
  console.log(`dependabot: closed #${issue.number} — alert #${alert} reads settled`);
  return "closed";
}

function closeStaleTickets(at, alerts) {
  const { opts, root, repo } = at;
  const found = searchIssues(at, `repo:${repo} type:issue state:open "${MARKER}" in:body`);
  if (!found.ok) return false;
  assert(Array.isArray(found.items), `the sweep walks the ${found.items === undefined ? "missing" : `${found.items.length}`} issue(s) the search answered, and a search that answers something that is not a list closes nothing while reporting the sweep done`);
  assert(alerts.every((a) => /^[0-9]+$/.test(String(a?.number))), `the sweep keeps the ticket of every one of the ${alerts.length} alert(s) read this run, and an alert row with no number keys a marker no ticket carries, so a settled ticket would be closed on a guess`);
  let ok = true;
  for (const issue of found.items) if (staleTicket(at, issue, alerts) === "refused") ok = false;
  return ok;
}

export function sweepAlerts({ root, opts }) {
  assert(opts.repo?.length > 0, `the alert list is read from ${JSON.stringify(opts.repo)}, and main resolves the repository before it calls sweepAlerts, so an empty one reads the account's whole alert feed as this repository's`);
  const repo = opts.repo;
  const at = { opts, root, repo };
  const listing = gh(opts, root, ["api", `repos/${repo}/dependabot/alerts?state=open`, "--paginate", "--slurp"]);
  if (!listing.ok) { console.error(`dependabot: the alert list could not be read — ${listing.out.trim()}`); return 1; }
  let pages = null;
  try { pages = JSON.parse(listing.out); } catch { pages = null; }
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) { console.error("dependabot: the alert payload is not a list — refusing to call it clean"); return 1; }
  const alerts = pages.flat();
  const open = actionable(alerts);
  assert(new Set(open.map(idOf)).size === open.length, `the ${open.length} open alert(s) file under ${open.map(idOf).join(", ")}, and two of them sharing a marker would file one ticket twice`);
  for (const alert of open) if (writeTicket(at, alert, idOf(alert)) === "refused") return 1;
  if (!closeStaleTickets(at, alerts)) return 1;
  console.log(`dependabot: ${open.length} high/critical open alert(s), ${alerts.length} alert(s) read in total${opts.dryRun ? " — dry run, no tracker writes" : ""}`);
  return 0;
}

function main() {
  const opts = parseAlertsArgs(process.argv.slice(2));
  if (opts === null) process.exit(2);
  const toplevel = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  assert(typeof toplevel.stdout === "string", `main reads the tree root out of git's ${JSON.stringify(toplevel.stdout)}, and a git that cannot be spawned leaves nothing to trim`);
  const root = toplevel.status === 0 ? toplevel.stdout.trim() : process.cwd();
  const detected = opts.repo === null ? spawnSync(opts.gh, ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd: root, encoding: "utf8" }) : { stdout: "" };
  assert(typeof detected.stdout === "string", `main takes the repository out of gh repo view's ${JSON.stringify(detected.stdout)}, and a gh that cannot be spawned answers nothing for it to trim`);
  const resolved = (opts.repo ?? detected.stdout).trim();
  if (!resolved) { console.error("dependabot: no repository — pass --repo OWNER/REPO"); process.exit(2); }
  process.exit(sweepAlerts({ root, opts: { ...opts, repo: resolved } }));
}

main();