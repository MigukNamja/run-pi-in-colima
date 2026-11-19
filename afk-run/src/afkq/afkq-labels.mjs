import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { endTicket } from "./afkq-banner.mjs";

export const READY_LABEL = "ready-for-agent";
export const HUMAN_LABEL = "ready-for-human";
export const TITLE_MAP_REL = join(".sandcastle", "logs", "titles.tsv");

export const labelNames = (parsed) => (parsed?.labels ?? []).map((l) => String(l?.name ?? l));

export async function ghIssueLabels(gh, number) {
  const parsed = JSON.parse(await gh(["issue", "view", String(number), "--json", "labels,state"]));
  const labels = labelNames(parsed);
  return { labels, state: String(parsed?.state ?? "OPEN").toUpperCase() };
}

export async function readyCheck({ gh, ticket, errOut }) {
  try {
    const { labels, state } = await ghIssueLabels(gh, ticket);
    const ready = state === "OPEN" && labels.includes(READY_LABEL);
    return { ready, labels, state };
  } catch (e) {
    errOut.write(`AFK queue: reading #${ticket}'s labels failed (${e?.message ?? e}) — proceeding on the last known state.\n`);
    return { ready: true, labels: null, state: null };
  }
}

export function labelsNow({ labels, state }) {
  const names = labels.length > 0 ? labels.join(", ") : "none";
  return state === "OPEN" ? names : `${names}; ${String(state).toLowerCase()}`;
}

export async function sessionStartGate({ action, state, ghFn, errOut }) {
  if (action.mode !== "ticket") return false;
  const ticket = action.pick.issue.number;
  const check = await readyCheck({ gh: ghFn, ticket, errOut });
  if (check.ready) return false;
  errOut.write(`AFK queue: #${ticket} no longer ready-for-agent (labels now: ${labelsNow(check)}) — skipped\n`);
  endTicket({ state, errOut, n: ticket, glyph: "⏸", detail: `skipped, no longer ready-for-agent (labels now: ${labelsNow(check)})` });
  const retried = state.retryAttempts > 0;
  state.tried.add(ticket);
  state.retryAction = null;
  state.retryAttempts = 0;
  state.lastRejection = null;
  if (!retried) state.tickets--;
  return true;
}

export function relabeledMidSessionComment({ ticket, check }) {
  return [
    `The AFK runner finished its session on #${ticket}, and the ticket's labels changed while it worked (labels now: ${labelsNow(check)}).`,
    "",
    "The commits already passed the landing gates, so the boundary still lands them, and the `#" + ticket + ":` commit subjects close this ticket as usual. If it should not have landed, revert the commits on main.",
  ].join("\n");
}

export async function preLandingCheck({ ghFn, ticket, state, errOut }) {
  if (ticket === null || state.escalated?.has(ticket)) return;
  const check = await readyCheck({ gh: ghFn, ticket, errOut });
  if (check.ready) return;
  errOut.write(`AFK queue: #${ticket} was relabeled during its session (labels now: ${labelsNow(check)}) — the gated work still lands and closes; the ticket got a comment.\n`);
  try {
    await ghFn(["issue", "comment", String(ticket), "--body", relabeledMidSessionComment({ ticket, check })]);
  } catch (e) {
    errOut.write(`AFK queue: commenting on the mid-session relabel of #${ticket} failed (${e?.message ?? e}).\n`);
  }
}

export function recordTitle({ root, issue, errOut }) {
  const title = String(issue?.title ?? "").replace(/[\t\r\n]+/g, " ").trim();
  if (!title) return;
  const file = join(root, TITLE_MAP_REL);
  try {
    if (!existsSync(file)) return;
    appendFileSync(file, `${issue.number}\t${title}\n`);
  } catch (e) {
    errOut.write(`AFK queue: recording #${issue.number}'s title for the human log failed (${e?.message ?? e}).\n`);
  }
}
