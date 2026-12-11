import { readFileSync } from "node:fs";
import { join } from "node:path";
import { json, run } from "./dependency-io.mjs";

const MARKER = "dependency-check:";
const SURFACE = JSON.parse(readFileSync(join(import.meta.dirname, "dependency-surface.json"), "utf8"));
const AGENT_LABEL = "ready-for-agent";
const HUMAN_LABEL = "ready-for-human";

const markerLine = (name) => `${MARKER} ${name}`;

function ticketName(issue) {
  const line = String(issue.body ?? "").split("\n").find((l) => l.startsWith(MARKER));
  return line ? line.slice(MARKER.length).trim() : null;
}

const canonicalState = (issue) => ({ ...issue, state: String(issue.state ?? "").toUpperCase() });

export function standingTickets(opts, root, repo, env = process.env) {
  const query = `repo:${repo} type:issue "${MARKER}" in:body`;
  const listing = run(opts, opts.gh, ["api", `search/issues?q=${encodeURIComponent(query)}`, "--paginate", "--slurp"], root, env);
  const pages = json(listing);
  if (!pages.ok || !Array.isArray(pages.payload) || !pages.payload.every((p) => p && Array.isArray(p.items ?? p))) return null;
  const byName = new Map();
  for (const issue of pages.payload.flatMap((p) => p.items ?? p)) { const name = ticketName(issue); if (name) byName.set(name, canonicalState(issue)); }
  return byName;
}

function bodyOf(row, verdict, read) {
  const pinned = row.pin ? `\`${row.pin}\`` : "nothing in package-lock.json";
  return [
    `The dependency check reads a newer \`${row.name}\` than the pin this repo carries.`,
    "",
    `- pinned: ${pinned}${row.constraint ? ` (declared \`${row.constraint}\`)` : ""}`,
    `- latest: \`${read.version}\`${read.at ? ` — published ${read.at}` : ""}`,
    `- source: ${row.kind}${row.repo ? ` (${row.repo})` : ""} — ${verdict.constraint}`,
    "",
    "Move the pin and let the checks land it; this checker never moves one. The ticket closes itself on a run that positively reads the pin current, and the marker names the dependency and never the version, so ten releases in a day stay one ticket.",
    "",
    markerLine(row.name),
  ].join("\n");
}

function write(opts, root, args) {
  const r = run(opts, opts.gh, args, root);
  if (!r.ok) console.error(`dependency-check: the tracker write failed — ${r.why}`);
  return r.ok;
}

function closeCurrent(opts, root, repo, row, read, ticket) {
  if (!ticket || ticket.state !== "OPEN") return "kept";
  if (opts.dryRun) { console.log(`dependency-check: would close the ${row.name} ticket — it reads current`); return "kept"; }
  return write(opts, root, ["issue", "close", "-R", repo, String(ticket.number), "--reason", "completed", "--comment", `Closed by the dependency check: \`${row.name}\` reads current at \`${read.version}\`.`]) ? "closed" : "refused";
}

export function labelFor(row, surface) {
  const paths = new Set([...(surface.paths ?? []), ...(surface.manifests ?? [])].map((entry) => entry?.path).filter(Boolean));
  return row.pinPath && paths.size > 0 && !paths.has(row.pinPath) ? AGENT_LABEL : HUMAN_LABEL;
}

function syncNewTicket(opts, root, repo, row, read, body) {
  const label = labelFor(row, SURFACE);
  if (opts.dryRun) { console.log(`dependency-check: would file a ${label} ticket for ${row.name} — pinned ${row.pin}, latest ${read.version}`); return "kept"; }
  return write(opts, root, ["issue", "create", "-R", repo, "--title", `A pinned dependency is behind: ${row.name}`, "--label", label, "--body", body]) ? "filed" : "refused";
}

function syncReopenedTicket(opts, root, repo, row, ticket) {
  if (opts.dryRun) { console.log(`dependency-check: would reopen the ${row.name} ticket — the pin is behind again`); return "kept"; }
  return write(opts, root, ["issue", "reopen", "-R", repo, String(ticket.number)]) ? "reopened" : "refused";
}

function syncUpdatedTicket(opts, root, repo, row, read, body, ticket) {
  if (String(ticket.body ?? "").includes(read.version)) return "kept";
  if (opts.dryRun) { console.log(`dependency-check: would update the ${row.name} ticket to ${read.version}`); return "kept"; }
  return write(opts, root, ["issue", "edit", String(ticket.number), "-R", repo, "--body", body]) ? "updated" : "refused";
}

export function syncTicket(opts, root, repo, row, verdict, read, ticket) {
  if (verdict.state === "current") return closeCurrent(opts, root, repo, row, read, ticket);
  const body = bodyOf(row, verdict, read);
  if (!ticket) return syncNewTicket(opts, root, repo, row, read, body);
  if (ticket.state === "CLOSED" && syncReopenedTicket(opts, root, repo, row, ticket) === "refused") return "refused";
  return syncUpdatedTicket(opts, root, repo, row, read, body, ticket);
}
