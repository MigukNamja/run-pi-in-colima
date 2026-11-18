import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OUTBOX_FILE } from "./afkq-constants.mjs";
import { READY_LABEL } from "./afkq-labels.mjs";

export const NEEDS_HUMAN_MARKER = "<!-- afk:needs-human -->";
export const HUMAN_LABEL = "ready-for-human";
const MAX_STEPS = 3;

export function readOutboxNote(outboxDir, number) {
  try {
    return readFileSync(join(outboxDir, OUTBOX_FILE(number)), "utf8").trim();
  } catch {
    return "";
  }
}

export function parseHandoffNote(note) {
  const text = String(note ?? "");
  const why = text.match(/^[ \t>*-]*(?:\*\*)?Why:(?:\*\*)?[ \t]*(\S.*)$/im)?.[1]?.replace(/\*\*$/, "").trim() ?? null;
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^[ \t>*-]*(?:\*\*)?Next steps:(?:\*\*)?[ \t]*$/i.test(l));
  const steps = [];
  if (at >= 0) {
    for (const l of lines.slice(at + 1)) {
      const m = l.match(/^\s*\d+[.)]\s+(\S.*)$/);
      if (!m) {
        if (steps.length > 0 || l.trim() !== "") break;
        continue;
      }
      steps.push(m[1].trim());
      if (steps.length === MAX_STEPS) break;
    }
  }
  return { why, steps };
}

export function genericSteps(ticket) {
  return [
    `Read the ticket and the AFK runner's earlier comments on #${ticket} to see what stopped the session.`,
    "Make the edit or the decision the ticket needs, or rewrite the ticket so an agent can do it.",
  ];
}

export function escalationComment({ ticket, why, tried, note }) {
  const parsed = parseHandoffNote(note);
  const steps = parsed.steps.length > 0 ? parsed.steps : genericSteps(ticket);
  return [
    NEEDS_HUMAN_MARKER,
    `**The AFK runner needs a human on #${ticket}.**`,
    "",
    `**Why:** ${parsed.why ?? why}`,
    "",
    `**What was tried:** ${tried}`,
    "",
    "**What to do next:**",
    ...steps.map((s, i) => `${i + 1}. ${s}`),
    "",
    `**To hand it back:** once done, run \`gh issue edit ${ticket} --add-label ${READY_LABEL} --remove-label ${HUMAN_LABEL}\`. If the remaining work is only a human-only landing, keep the ticket's \`## Scope\` block accurate.`,
  ].join("\n");
}

async function currentFacts(gh, ticket) {
  try {
    const parsed = JSON.parse(await gh(["issue", "view", String(ticket), "--json", "labels,comments"]));
    return {
      labels: (parsed?.labels ?? []).map((l) => String(l?.name ?? l)),
      marked: (parsed?.comments ?? []).some((c) => String(c?.body ?? "").includes(NEEDS_HUMAN_MARKER)),
    };
  } catch {
    return { labels: null, marked: false };
  }
}

async function postHandoff({ gh, ticket, body, errOut }) {
  try {
    await gh(["issue", "comment", String(ticket), "--body", body]);
    return "handoff comment";
  } catch (e) {
    errOut.write(`AFK queue: escalating #${ticket} — posting the handoff comment failed (${e?.message ?? e}).\n`);
    return null;
  }
}

async function swapLabels({ gh, ticket, summary, errOut }) {
  try {
    await gh(["issue", "edit", String(ticket), "--add-label", HUMAN_LABEL, "--remove-label", READY_LABEL]);
    summary.escalated = (summary.escalated ?? 0) + 1;
    return "relabeled ready-for-human";
  } catch (e) {
    errOut.write(`AFK queue: escalating #${ticket} — the ${HUMAN_LABEL} relabel failed (${e?.message ?? e}); the ticket stays ${READY_LABEL} and is not re-picked this invocation.\n`);
    return null;
  }
}

export async function escalateTicket({ gh, ticket, why, tried, outboxDir, errOut, state, summary, note = null }) {
  (state.escalated ??= new Set()).add(ticket);
  state.tried.add(ticket);
  const facts = await currentFacts(gh, ticket);
  const swapped = facts.labels !== null && facts.labels.includes(HUMAN_LABEL) && !facts.labels.includes(READY_LABEL);
  const body = escalationComment({ ticket, why, tried, note: note ?? readOutboxNote(outboxDir, ticket) });
  const done = [
    facts.marked ? null : await postHandoff({ gh, ticket, body, errOut }),
    swapped ? null : await swapLabels({ gh, ticket, summary, errOut }),
  ].filter(Boolean);
  if (done.length > 0) errOut.write(`AFK queue: #${ticket} needs a human — ${done.join(" and ")}; the ticket stays open.\n`);
}

export function escalationFor({ turn, ticket, state, summary }) {
  if (ticket === null) return null;
  const note = readOutboxNote(turn.outboxDir, ticket);
  return (reason) => escalateTicket({ gh: turn.ghFn, ticket, outboxDir: turn.outboxDir, errOut: turn.errOut, state, summary, note, ...reason });
}
