import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OUTBOX_FILE } from "./afkq-constants.mjs";
import { HUMAN_LABEL, labelNames, READY_LABEL } from "./afkq-labels.mjs";
import { postHandoff as postHandoffToTickets } from "../afkepilogue.mjs";

export const NEEDS_HUMAN_MARKER = "<!-- afk:needs-human -->";
const MAX_STEPS = 3;

export function readOutboxNote(outboxDir, number) {
  assert(typeof outboxDir === "string" && outboxDir.length > 0, `readOutboxNote reads the session's hand-back note out of ${JSON.stringify(outboxDir)}, the outbox the ticket's own session writes it to`);
  assert(Number.isInteger(number) && number > 0, `readOutboxNote reads the note of #${JSON.stringify(number)}, and OUTBOX_FILE names that file as ${number}.md there — a number that is not one reads a path no session wrote`);
  try {
    return readFileSync(join(outboxDir, OUTBOX_FILE(number)), "utf8").trim();
  } catch {
    return "";
  }
}

const STEP_LINE = /^\s*\d+[.)]\s+(\S.*)$/;

function stepsAfter(lines) {
  assert(Array.isArray(lines), `stepsAfter reads the lines under the "Next steps:" header, which arrived as the ${typeof lines} the hand-back list is parsed from`);
  const steps = [];
  for (const l of lines) {
    const m = l.match(STEP_LINE);
    if (m) steps.push(m[1].trim());
    else if (steps.length > 0 || l.trim() !== "") break;
    if (steps.length === MAX_STEPS) break;
  }
  assert(steps.length <= MAX_STEPS, `stepsAfter kept ${steps.length} of the hand-back steps, and the comment the human reads is capped at ${MAX_STEPS} — more than that is a transcript, not a to-do list`);
  return steps;
}

export function parseHandoffNote(note) {
  assert(note === undefined || note === null || typeof note === "string", `parseHandoffNote reads the session's own hand-back note as ${typeof note}; the escalation comment quotes its reason and its steps`);
  const text = String(note ?? "");
  const why = text.match(/^[ \t>*-]*(?:\*\*)?Why:(?:\*\*)?[ \t]*(\S.*)$/im)?.[1]?.replace(/\*\*$/, "").trim() ?? null;
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^[ \t>*-]*(?:\*\*)?Next steps:(?:\*\*)?[ \t]*$/i.test(l));
  const parsed = { why, steps: at >= 0 ? stepsAfter(lines.slice(at + 1)) : [] };
  assert(parsed.why === null || parsed.why.length > 0, `parseHandoffNote read the session's own reason as ${JSON.stringify(parsed.why)}, and escalationComment prints it after "**Why:**" — an empty one leaves the human a heading and no explanation`);
  assert(Array.isArray(parsed.steps), `parseHandoffNote handed back the ${typeof parsed.steps} it found under "Next steps:", and escalationComment spreads them as the numbered list the human follows`);
  return parsed;
}

export function genericSteps(ticket) {
  assert(Number.isInteger(ticket), `genericSteps writes the fallback hand-back list for #${JSON.stringify(ticket)}, which is not an issue number`);
  assert(ticket > 0, `the fallback list is filed against #${ticket}, and the hand-back command the comment prints edits that ticket by number`);
  return [
    `Read the ticket and the AFK runner's earlier comments on #${ticket} to see what stopped the session.`,
    "Make the edit or the decision the ticket needs, or rewrite the ticket so an agent can do it.",
  ];
}

export function escalationComment({ ticket, why, tried, note }) {
  const parsed = parseHandoffNote(note);
  assert(parsed.why !== null || typeof why === "string", `the comment has to say why the ticket needs a human: the session's note carried no "Why:" line, so it falls back to the queue's own reason, ${JSON.stringify(why)}`);
  const steps = parsed.steps.length > 0 ? parsed.steps : genericSteps(ticket);
  const body = [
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
  assert(body.startsWith(NEEDS_HUMAN_MARKER), `the comment leads with ${NEEDS_HUMAN_MARKER} because currentFacts decides whether to post it again by looking for that marker in the ticket's existing comments; a comment without it is posted once more on every invocation`);
  return body;}

async function currentFacts(gh, ticket) {
  assert(Number.isInteger(ticket), `currentFacts reads the labels and the comments of #${JSON.stringify(ticket)} to see whether the handoff already ran`);
  assert(typeof gh === "function", `currentFacts reads the ticket's current labels and comments through ${JSON.stringify(typeof gh)}; it cannot`);
  try {
    const parsed = JSON.parse(await gh(["issue", "view", String(ticket), "--json", "labels,comments"]));
    return {
      labels: labelNames(parsed),
      marked: (parsed?.comments ?? []).some((c) => String(c?.body ?? "").includes(NEEDS_HUMAN_MARKER)),
    };
  } catch {
    return { labels: null, marked: false };
  }
}

async function postHandoff({ gh, ticket, body, errOut }) {
  assert(Number.isInteger(ticket), `postHandoff posts the handoff comment on #${JSON.stringify(ticket)}, which is not an issue number`);
  assert(typeof body === "string" && body.length > 0, `postHandoff posts the ${JSON.stringify(String(body).slice(0, 60))} the human has to read on #${ticket}, and an empty comment marks the ticket handed off with nothing in it`);
  try {
    await postHandoffToTickets({ gh, tickets: [ticket], body });
    return "handoff comment";
  } catch (e) {
    errOut.write(`AFK queue: escalating #${ticket} — posting the handoff comment failed (${e?.message ?? e}).\n`);
    return null;
  }
}

async function swapLabels({ gh, ticket, errOut }) {
  assert(Number.isInteger(ticket), `swapLabels moves #${JSON.stringify(ticket)} off ready-for-agent and onto ${HUMAN_LABEL}, which is not an issue number`);
  assert(typeof errOut.write === "function", `a relabel that fails is reported to ${JSON.stringify(typeof errOut.write)}; without it the ticket silently stays ${READY_LABEL} and is re-picked`);
  try {
    await gh(["issue", "edit", String(ticket), "--add-label", HUMAN_LABEL, "--remove-label", READY_LABEL]);
    return "relabeled ready-for-human";
  } catch (e) {
    errOut.write(`AFK queue: escalating #${ticket} — the ${HUMAN_LABEL} relabel failed (${e?.message ?? e}); the ticket stays ${READY_LABEL} and is not re-picked this invocation.\n`);
    return null;
  }
}

async function handoffOnce({ gh, ticket, facts, state, body, errOut }) {
  assert(typeof facts === "object" && facts !== null, `handoffOnce decides whether to post again off the ${JSON.stringify(facts)} currentFacts read from the ticket`);
  assert(typeof state === "object" && state !== null, `handoffOnce remembers the tickets it already posted to on the ${typeof state} the night carries, and forgetting that posts the same handoff twice in one run`);
  const posted = (state.handoffPosted ??= new Set());
  if (facts.marked || posted.has(ticket)) return null;
  const done = await postHandoff({ gh, ticket, body, errOut });
  if (done) posted.add(ticket);
  return done;
}

const alreadySwapped = (labels) => {
  assert(labels === null || Array.isArray(labels), `alreadySwapped reads the ${typeof labels} labels currentFacts fetched to decide whether the relabel still has to run, and escalateTicket skips the relabel on a yes`);
  const swapped = labels !== null && labels.includes(HUMAN_LABEL) && !labels.includes(READY_LABEL);
  assert(swapped === false || labels === null || labels.includes(HUMAN_LABEL), `alreadySwapped answered yes to a ticket whose ${JSON.stringify(labels)} carries no ${HUMAN_LABEL}, and a yes is the only thing that stops escalateTicket relabelling a swap that never landed`);
  return swapped;
};

export async function escalateTicket({ gh, ticket, why, tried, outboxDir, errOut, state, summary, note = null }) {
  assert(typeof state === "object" && state !== null, `escalateTicket records #${ticket} in state.escalated and state.tried so the night does not escalate it twice, and it arrived as ${typeof state}`);
  assert(typeof summary === "object" && summary !== null, `escalateTicket counts the escalation on the night's summary, which is what the report prints; anything else counts it nowhere`);
  const first = !(state.escalated ??= new Set()).has(ticket);
  state.escalated.add(ticket);
  state.tried.add(ticket);
  const facts = await currentFacts(gh, ticket);
  const body = escalationComment({ ticket, why, tried, note: note ?? readOutboxNote(outboxDir, ticket) });
  const commented = await handoffOnce({ gh, ticket, facts, state, body, errOut });
  const relabeled = alreadySwapped(facts.labels) ? null : await swapLabels({ gh, ticket, errOut });
  const done = [commented, relabeled].filter(Boolean);
  if (first && done.length > 0) summary.escalated = (summary.escalated ?? 0) + 1;
  if (done.length > 0) errOut.write(`AFK queue: #${ticket} needs a human — ${done.join(" and ")}; the ticket stays open.\n`);
}

export function escalationFor({ turn, ticket, state, summary }) {
  assert(typeof turn === "object" && turn !== null, `escalationFor builds the queue's escalate hook from the ${typeof turn} it was handed, and reads the tracker, the outbox and the run's stderr off it`);
  assert(ticket === null || Number.isInteger(ticket), `escalationFor builds the escalate hook guardRun calls for #${JSON.stringify(ticket)}, which is neither an issue number nor the null it is handed when the run picked no ticket`);
  if (ticket === null) return null;
  const note = readOutboxNote(turn.outboxDir, ticket);
  return (reason) => escalateTicket({ gh: turn.ghFn, ticket, outboxDir: turn.outboxDir, errOut: turn.errOut, state, summary, note, ...reason });
}
