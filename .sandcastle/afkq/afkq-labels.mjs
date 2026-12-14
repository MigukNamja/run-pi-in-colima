import assert from "node:assert/strict";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { endTicket } from "./afkq-banner.mjs";

export const READY_LABEL = "ready-for-agent";
export const HUMAN_LABEL = "ready-for-human";
export const TITLE_MAP_REL = join(".sandcastle", "logs", "titles.tsv");

export const labelNames = (parsed) => {
  assert(Array.isArray(parsed?.labels ?? []), `labelNames reads the issue's labels off ${JSON.stringify(parsed?.labels)}, and the tracker answers a list`);
  const names = (parsed?.labels ?? []).map((l) => String(l?.name ?? l));
  assert(names.every((n) => typeof n === "string"), `labelNames mapped the issue's labels to ${JSON.stringify(names)}, and every caller compares a label against a word`);
  return names;
};

export async function ghIssueLabels(gh, number) {
  assert(Number.isInteger(number) && number > 0, `ghIssueLabels reads #${number}'s labels before the run spends a session on it`);
  const parsed = JSON.parse(await gh(["issue", "view", String(number), "--json", "labels,state"]));
  const labels = labelNames(parsed);
  assert(labels.every((l) => typeof l === "string"), `ghIssueLabels read ${JSON.stringify(labels)} off #${number}, and every caller compares a label against a word`);
  return { labels, state: String(parsed?.state ?? "OPEN").toUpperCase() };
}

export async function readyCheck({ gh, ticket, errOut }) {
  assert(Number.isInteger(ticket) && ticket > 0, `readyCheck asks the tracker whether #${ticket} is still ready-for-agent`);
  try {
    const { labels, state } = await ghIssueLabels(gh, ticket);
    const ready = state === "OPEN" && labels.includes(READY_LABEL);
    assert(Array.isArray(labels) && typeof state === "string", `readyCheck answered #${ticket} with ${JSON.stringify({ labels, state })}, and the caller reads a label list and a state off it`);
    return { ready, labels, state };
  } catch (e) {
    errOut.write(`AFK queue: reading #${ticket}'s labels failed (${e?.message ?? e}) — proceeding on the last known state.\n`);
    return { ready: true, labels: null, state: null };
  }
}

export function labelsNow({ labels, state }) {
  assert(Array.isArray(labels), `labelsNow prints the ticket's labels off ${JSON.stringify(labels)}; a check that could not read them carries none`);
  const names = labels.length > 0 ? labels.join(", ") : "none";
  assert(names.length > 0, `labelsNow printed ${JSON.stringify(names)} beside the ticket's state, and a blank leaves the console line without its labels`);
  return state === "OPEN" ? names : `${names}; ${String(state).toLowerCase()}`;
}

export async function sessionStartGate({ action, state, ghFn, errOut }) {
  assert(action && typeof action.mode === "string", `sessionStartGate asks the tracker before spending a session, and the action arrived as ${JSON.stringify(action)}`);
  if (action.mode !== "ticket") return false;
  const { issue } = action.pick;
  const ticket = issue.number;
  const check = await readyCheck({ gh: ghFn, ticket, errOut });
  if (check.ready) return false;
  assert(check.ready === false, `sessionStartGate is skipping #${ticket} as no longer ready-for-agent, and the check it just read called the ticket ready`);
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
  assert(Number.isInteger(ticket) && ticket > 0, `relabeledMidSessionComment tells the tracker what happened on #${ticket}`);
  assert(check && typeof check === "object", `relabeledMidSessionComment tells the human the ticket's labels now read ${JSON.stringify(check)}, which the pre-landing check read off the tracker`);
  return [    `The AFK runner finished its session on #${ticket}, and the ticket's labels changed while it worked (labels now: ${labelsNow(check)}).`,
    "",
    "The commits already passed the landing gates, so the boundary still lands them, and the `#" + ticket + ":` commit subjects close this ticket as usual. If it should not have landed, revert the commits on main.",
  ].join("\n");
}

export async function preLandingCheck({ ghFn, ticket, state, errOut }) {
  assert(ticket === null || Number.isInteger(ticket), `preLandingCheck re-reads the tracker's labels for the ticket it is about to land; a strand with no ticket passes a null, not a placeholder`);
  assert(ghFn === undefined || typeof ghFn === "function", `preLandingCheck asks ${typeof ghFn} for the ticket's labels before the gated work lands`);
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
  assert(root && typeof root === "string", `recordTitle appends the ticket's title under ${JSON.stringify(root)}, at ${TITLE_MAP_REL}`);
  assert(issue && typeof issue === "object", `recordTitle reads the title off ${JSON.stringify(issue)}, which the pick hands it beside the ticket number`);
  const title = String(issue?.title ?? "").replace(/[\t\r\n]+/g, " ").trim();
  if (!title) return;
  try {
    const file = join(root, TITLE_MAP_REL);
    if (!existsSync(file)) return;
    appendFileSync(file, `${issue.number}\t${title}\n`);
  } catch (e) {
    errOut.write(`AFK queue: recording #${issue.number}'s title for the human log failed (${e?.message ?? e}).\n`);
  }
}
