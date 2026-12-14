import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { json, runProgram } from "./dependency-io.mjs";

const MARKER = "dependency-check:";
const SURFACE = JSON.parse(readFileSync(join(import.meta.dirname, "dependency-surface.json"), "utf8"));
const AGENT_LABEL = "ready-for-agent";
const HUMAN_LABEL = "ready-for-human";

function ticketName(issue) {
  assert(typeof issue === "object" && issue !== null, `ticketName reads the marker line out of the body of ${JSON.stringify(issue)}, and standingTickets hands it the issue objects gh's search returned`);
  const line = String(issue.body ?? "").split("\n").find((l) => l.startsWith(MARKER));
  if (!line) return null;
  const name = line.slice(MARKER.length).trim();
  assert(name.length > 0, `ticketName read a bare marker on ${JSON.stringify(issue.title)}, and standingTickets keys its map on this name — a blank key would collapse every unmarked ticket into one entry`);
  return name;
}

export function standingTickets(opts, root, repo, env = process.env) {
  assert(repo.length > 0, `standingTickets searches ${JSON.stringify(repo)} for the marker, and a blank repository would list every issue in every repository gh can see`);
  assert(opts.gh.length > 0, `standingTickets lists with ${JSON.stringify(opts.gh)}, which the caller hands it as the gh binary it resolved; an empty one spawns nothing`);
  const query = `repo:${repo} type:issue "${MARKER}" in:body`;
  const listing = runProgram(opts, { bin: opts.gh, args: ["api", `search/issues?q=${encodeURIComponent(query)}`, "--paginate", "--slurp"] }, root, env);
  const pages = json(listing);
  if (!pages.ok || !Array.isArray(pages.payload) || !pages.payload.every((p) => p && Array.isArray(p.items ?? p))) return null;
  const byName = new Map();
  for (const issue of pages.payload.flatMap((p) => p.items ?? p)) {
    const name = ticketName(issue);
    if (name) byName.set(name, { ...issue, state: String(issue.state ?? "").toUpperCase() });
  }
  return byName;
}

function bodyOf(row, verdict, read) {
  assert(typeof row.name === "string" && row.name.length > 0, `bodyOf writes the ticket for ${JSON.stringify(row.name)}, and the marker line at the end names the dependency the next run searches for`);
  const pinned = row.pin ? `\`${row.pin}\`` : "nothing in package-lock.json";
  const body = [
    `The dependency check reads a newer \`${row.name}\` than the pin this repo carries.`,
    "",
    `- pinned: ${pinned}${row.constraint ? ` (declared \`${row.constraint}\`)` : ""}`,
    `- latest: \`${read.version}\`${read.at ? ` — published ${read.at}` : ""}`,
    `- source: ${row.kind}${row.repo ? ` (${row.repo})` : ""} — ${verdict.constraint}`,
    "",
    "Move the pin and let the checks land it; this checker never moves one. The ticket closes itself on a run that positively reads the pin current, and the marker names the dependency and never the version, so ten releases in a day stay one ticket.",
    "",
    `${MARKER} ${row.name}`,
  ].join("\n");
  assert(body.endsWith(`${MARKER} ${row.name}`), `bodyOf ended the ${row.name} ticket with ${JSON.stringify(body.slice(-40))}, and standingTickets finds the ticket by that line — a body without it files a second ticket for the same dependency`);
  return body;
}

export function openTracker(opts, root, repo) {
  assert(typeof opts === "object" && opts !== null && typeof opts.gh === "string" && opts.gh.length > 0, `openTracker carries the gh binary ${JSON.stringify(opts?.gh)} every write spawns, and an empty one files nothing anywhere`);
  assert(typeof root === "string" && root.length > 0, `openTracker writes gh in ${JSON.stringify(root)}, and a blank root writes in the process's own directory instead of the repository the ticket belongs to`);
  assert(typeof repo === "string" && repo.length > 0, `openTracker writes tickets in ${JSON.stringify(repo)}, and a blank repository writes them in whatever repository gh falls back to`);
  return { opts, root, repo };
}

function write(tracker, args) {
  assert(Array.isArray(args) && args.every((a) => typeof a === "string" && a.length > 0), `write ran ${JSON.stringify(args)}, and a blank argument reaches gh as an empty flag instead of the value the caller meant`);
  assert(args.includes(tracker.repo), `write sends ${JSON.stringify(args)} to gh and every branch names the repository it writes in; a list without ${JSON.stringify(tracker.repo)} writes the ticket in whatever repository gh falls back to`);
  const { opts, root } = tracker;
  const r = runProgram(opts, { bin: opts.gh, args }, root);
  if (!r.ok) console.error(`dependency-check: the tracker write failed — ${r.why}`);
  return r.ok;
}

function closeCurrent(tracker, row, read, ticket) {
  assert(typeof read.version === "string" && read.version.length > 0, `closeCurrent closes the ${row.name} ticket because it reads current at ${JSON.stringify(read.version)}; a blank version would close it on a reading that said nothing`);
  assert(typeof tracker.repo === "string" && tracker.repo.length > 0, `closeCurrent closes #${ticket?.number} in ${JSON.stringify(tracker.repo)}, and a blank repository closes a ticket in whatever repository gh defaults to`);
  if (!ticket || ticket.state !== "OPEN") return "kept";
  if (tracker.opts.dryRun) { console.log(`dependency-check: would close the ${row.name} ticket — it reads current`); return "kept"; }
  const { opts, root, repo } = tracker;
  return write(tracker, ["issue", "close", "-R", repo, String(ticket.number), "--reason", "completed", "--comment", `Closed by the dependency check: \`${row.name}\` reads current at \`${read.version}\`.`]) ? "closed" : "refused";
}

export function labelFor(row, surface) {
  assert(row.pinPath === undefined || typeof row.pinPath === "string", `labelFor compares ${JSON.stringify(row.pinPath)} against the surface's paths, and a pin path that is not a string could never match one, labelling every row ready-for-agent`);
  assert(Array.isArray(surface.paths ?? []) && Array.isArray(surface.manifests ?? []), `labelFor read the surface as ${JSON.stringify(surface)}, and a surface whose paths are not an array spreads it character by character into the set it matches against`);
  const paths = new Set([...(surface.paths ?? []), ...(surface.manifests ?? [])].map((entry) => entry?.path).filter(Boolean));
  return row.pinPath && paths.size > 0 && !paths.has(row.pinPath) ? AGENT_LABEL : HUMAN_LABEL;
}

function syncNewTicket(tracker, row, reading) {
  const { read, verdict } = reading;
  const body = bodyOf(row, verdict, read);
  assert(typeof body === "string" && body.length > 0, `syncNewTicket files the ${row.name} ticket with ${JSON.stringify(body.slice(0, 40))} as its body, and a blank body files a ticket that says nothing`);
  assert(typeof read.version === "string" && read.version.length > 0, `syncNewTicket announces ${read.version} as the newest ${row.name}, and a blank version leaves the dry run naming no release`);
  const label = labelFor(row, SURFACE);
  if (tracker.opts.dryRun) { console.log(`dependency-check: would file a ${label} ticket for ${row.name} — pinned ${row.pin}, latest ${read.version}`); return "kept"; }
  const { root, repo } = tracker;
  return write(tracker, ["issue", "create", "-R", repo, "--title", `A pinned dependency is behind: ${row.name}`, "--label", label, "--body", body]) ? "filed" : "refused";
}

function syncReopenedTicket(tracker, row, ticket) {
  assert(typeof ticket === "object" && ticket !== null, `syncReopenedTicket reopens the ticket standingTickets found for ${row.name}, and syncTicket calls it only for one whose state is CLOSED`);
  assert(String(ticket.number).length > 0, `syncReopenedTicket reopens ${JSON.stringify(ticket.number)}, and a ticket without a number reopens nothing`);
  if (tracker.opts.dryRun) { console.log(`dependency-check: would reopen the ${row.name} ticket — the pin is behind again`); return "kept"; }
  return write(tracker, ["issue", "reopen", "-R", tracker.repo, String(ticket.number)]) ? "reopened" : "refused";
}

function syncUpdatedTicket(tracker, row, reading, ticket) {
  const { read, verdict } = reading;
  const body = bodyOf(row, verdict, read);
  assert(typeof read.version === "string" && read.version.length > 0, `syncUpdatedTicket leaves the ticket alone once its body already carries ${JSON.stringify(read.version)}, and a blank version is carried by every body, so no update would ever happen`);
  assert(typeof body === "string" && body.length > 0, `syncUpdatedTicket edits #${ticket?.number} to the body for ${row.name}, and a blank body empties a ticket the tracker still carries`);
  if (String(ticket.body ?? "").includes(read.version)) return "kept";
  if (tracker.opts.dryRun) { console.log(`dependency-check: would update the ${row.name} ticket to ${read.version}`); return "kept"; }
  return write(tracker, ["issue", "edit", String(ticket.number), "-R", tracker.repo, "--body", body]) ? "updated" : "refused";
}

export function syncTicket(tracker, row, reading, ticket) {
  const { verdict, read } = reading;
  assert(typeof verdict.state === "string" && verdict.state.length > 0, `syncTicket branches on the reading it was given for ${row.name} (${JSON.stringify(verdict)}), and an empty state is neither current nor behind, so the ticket would be rewritten as behind`);
  assert(ticket === null || ticket === undefined || typeof ticket === "object", `syncTicket files a ticket when none stands for ${row.name} and updates the one that does; ${JSON.stringify(ticket)} is neither`);
  if (verdict.state === "current") return closeCurrent(tracker, row, read, ticket);
  if (!ticket) return syncNewTicket(tracker, row, reading);
  if (ticket.state === "CLOSED" && syncReopenedTicket(tracker, row, ticket) === "refused") return "refused";
  return syncUpdatedTicket(tracker, row, reading, ticket);
}
