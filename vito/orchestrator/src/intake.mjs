import { execFileSync } from "node:child_process";

export const DEFAULT_MAX_PARALLEL = 3;
export const READY_LABEL = "ready-for-agent";
export const PARKED_PREFIX = "afk/parked/";
const OCCUPYING_STATUSES = ["queued", "running"];

const labelName = (l) => (typeof l === "string" ? l : l?.name);

export async function readyTickets(gh) {
  const raw = await gh(["issue", "list", "--state", "open", "--label", READY_LABEL, "--limit", "100", "--json", "number,title,body,labels"]);
  return JSON.parse(raw)
    .filter((issue) => !(issue.labels ?? []).some((l) => labelName(l) === "umbrella"))
    .sort((a, b) => a.number - b.number);
}

export async function openBlockers(gh, number) {
  const parsed = JSON.parse(await gh(["api", `repos/{owner}/{repo}/issues/${number}/dependencies/blocked_by`]));
  if (!Array.isArray(parsed)) throw new Error(`blocked_by list for #${number} is not an array — gh API shape drifted`);
  return parsed.filter((b) => String(b?.state ?? "open").toLowerCase() === "open").map((b) => Number(b.number));
}

function git(root, args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function parkedTickets(root) {
  const listing = git(root, ["for-each-ref", "--format=%(refname:short) %(objectname)", `refs/heads/${PARKED_PREFIX}`]) ?? "";
  const parked = new Set();
  for (const line of listing.split("\n").filter(Boolean)) {
    const [name, tip] = line.split(" ");
    const ticket = Number(name.slice(PARKED_PREFIX.length));
    if (Number.isInteger(ticket) && git(root, ["merge-base", "--is-ancestor", tip, "HEAD"]) === null) parked.add(ticket);
  }
  return parked;
}

export function taskFor(issue) {
  return `Work GitHub issue #${issue.number}: ${issue.title}\n\n${issue.body ?? ""}`.trimEnd();
}

export function freeSlots(rows, max) {
  return Math.max(0, max - rows.filter((row) => OCCUPYING_STATUSES.includes(row.status)).length);
}

export async function pickable(gh, issue, { parked, started }) {
  if (started.has(issue.number)) return { ok: false, reason: "already started" };
  if (parked.has(issue.number)) return { ok: false, reason: "parked" };
  const blockers = await openBlockers(gh, issue.number);
  if (blockers.length === 0) return { ok: true };
  const root = blockers.find((b) => parked.has(b));
  return { ok: false, reason: root === undefined ? `blocked by #${blockers[0]}` : `depends on parked #${root}` };
}

export async function intakeOnce({ gh, steward, parked = new Set(), started = new Map(), max = DEFAULT_MAX_PARALLEL, log = () => {} }) {
  let slots = freeSlots(await steward.listRuns(), max);
  const startedNow = [];
  if (slots === 0) return { started: startedNow, reason: "no free slot" };
  for (const issue of await readyTickets(gh)) {
    if (slots === 0) break;
    const verdict = await pickable(gh, issue, { parked, started });
    if (!verdict.ok) {
      log(`#${issue.number} skipped — ${verdict.reason}`);
      continue;
    }
    const { id } = await steward.startRun({ task: taskFor(issue), issue: issue.number });
    started.set(issue.number, id);
    startedNow.push({ issue: issue.number, runId: id });
    slots -= 1;
  }
  return { started: startedNow, reason: startedNow.length === 0 ? "no unblocked ticket" : null };
}
