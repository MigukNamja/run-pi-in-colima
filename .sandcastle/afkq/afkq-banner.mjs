import assert from "node:assert/strict";

export const BANNER_MARKER = "AFK» ";

const MODEL_TERMINAL = /AFK([⏸✘]) #(\d+)/g;
const ADMITTED = ["▶", "✓", "✔", "⏸", "✘", "◌"];
const bannersOf = (state) => {
  assert(typeof state === "object" && state !== null, `bannersOf writes the open-ticket map onto the loop record and reads it back off the same object, and this call was handed ${typeof state}, so no banner would land where the exit flush looks for it`);
  assert(state.banners === undefined || state.banners.open instanceof Map, `bannersOf returns the map its callers read with .get, .set and .delete, and the state handed in carries ${typeof state.banners?.open} there, so the first ▶ line would throw where the open tickets live`);
  state.banners ??= { open: new Map(), detach: null };
  return state.banners;
};
const line = (glyph, n, title, detail) => {
  assert(Number.isInteger(n), `line renders "ISSUE #${JSON.stringify(n)}", and the console filter admits an ISSUE line only when its number is digits, so a banner built from anything else is dropped and its ticket stays open`);
  assert(ADMITTED.includes(glyph), `line renders the banner with the glyph ${JSON.stringify(glyph)}, which is not one the console filter admits, so the line is filtered out and its start never pairs`);
  return `${BANNER_MARKER}${glyph} ISSUE #${n} : ${String(title ?? "").replace(/[\r\n]+/g, " ").trim() || "[title unresolved]"}${detail ? ` — ${detail}` : ""}\n`;
};

export function endTicket({ state, errOut, n, glyph, detail }) {
  assert(Number.isInteger(n), `endTicket deletes the open ticket ${JSON.stringify(n)} out of the map beginTicket keyed by that same number, so a key that is not the ticket number leaves its ▶ line unmatched`);
  assert(ADMITTED.includes(glyph), `endTicket renders the terminal line with the glyph ${JSON.stringify(glyph)}, and a glyph the console filter does not admit is dropped, leaving the ticket's start unpaired`);
  const { open } = bannersOf(state);
  const entry = open.get(n);
  if (!entry) return false;
  open.delete(n);
  const modelSpoke = (glyph === "⏸" || glyph === "✘") && entry.modelTerminal;
  if (!modelSpoke) errOut.write(line(glyph, n, entry.title, detail));
  return true;
}

export function beginTicket({ state, errOut, n, title, attempt = 1, attempts = 1 }) {
  assert(Number.isInteger(n), `beginTicket keys the open-ticket map by ${JSON.stringify(n)}, the number the queue later ends the ticket with, and a key that is not it leaves the ▶ line unpaired until the exit flush`);
  assert(Number.isInteger(attempts) && attempts >= 1, `beginTicket prints "attempt ${attempt}/${attempts}" from the queue's retry counter, and ${JSON.stringify(attempts)} is not a count of attempts that counter can have made`);
  endTicket({ state, errOut, n, glyph: "✘", detail: "the previous attempt ended without a status" });
  bannersOf(state).open.set(n, { title, modelTerminal: false });
  errOut.write(line("▶", n, title, attempt > 1 ? `attempt ${attempt}/${attempts}` : ""));
}

export function settledAtPick({ state, errOut, n, title, glyph, detail }) {
  assert(Number.isInteger(n), `settledAtPick opens and closes ticket ${JSON.stringify(n)} in one call, so a number that is not the ticket's leaves both the start and the terminal line off the ticket the launcher settled`);
  assert(ADMITTED.includes(glyph), `settledAtPick settles ticket ${JSON.stringify(n)} with the glyph ${JSON.stringify(glyph)}, and an unadmitted glyph takes the ticket out of the open map while printing nothing the console keeps`);
  beginTicket({ state, errOut, n, title });
  endTicket({ state, errOut, n, glyph, detail });
}

export function closedByLauncher({ state, n }) {
  assert(Number.isInteger(n), `closedByLauncher drops the open ticket ${JSON.stringify(n)} because the launcher closed it itself, and a key that is not the number beginTicket wrote leaves the exit flush rendering a terminal line for a closed ticket`);
  assert(state.banners === undefined || state.banners.open instanceof Map, `closedByLauncher removes one ticket from the open map, and the state handed in carries ${typeof state.banners?.open} there, so the launcher's own close would leave the ticket open`);
  bannersOf(state).open.delete(n);
}

export function noteModelMarkers(state, event) {
  const { open } = bannersOf(state);
  assert(open instanceof Map, `noteModelMarkers marks the entries the open map holds so their terminal line is not written twice, and the state carried ${typeof open} there, so a ticket the model answered with ✘ would still print its failure banner`);
  assert(typeof event === "object" && event !== null, `noteModelMarkers greps the JSON text of the runner's stream event for the model's own markers, and it was handed ${typeof event}, which carries no text to grep, so a marker in the session goes unnoticed`);
  if (open.size === 0) return;
  let text;
  try {
    text = JSON.stringify(event);
  } catch {
    return;
  }
  for (const m of String(text ?? "").matchAll(MODEL_TERMINAL)) {
    const entry = open.get(Number(m[2]));
    if (entry) entry.modelTerminal = true;
  }
}

export function openTickets(state) {
  const open = bannersOf(state).open;
  assert(open instanceof Map, `openTickets lists the open tickets for flushOpen and failOpen to end, and the state carried ${typeof open} where the open tickets live, so a ticket would end the run with no terminal line`);
  const tickets = [...open.keys()];
  assert(tickets.every((n) => Number.isInteger(n)), `openTickets listed the open tickets as ${JSON.stringify(tickets)}, but beginTicket keyed that map by the ticket number, so a key that is not one names a ticket no banner can end`);
  return tickets;
}

export function flushOpen({ state, errOut, stopReason }) {
  assert(state.landed === undefined || state.landed instanceof Set, `flushOpen asks state.landed whether an open ticket landed with .has(ticket), and this state carries ${typeof state.landed?.has} there, so every open ticket would be flushed as not finished`);
  assert(state.staged === undefined || state.staged instanceof Set, `flushOpen asks state.staged whether an open ticket's commits sit on the staging branch with .has(ticket), and this state carries ${typeof state.staged?.has} there, so a staged ticket would be reported as unfinished work`);
  for (const n of openTickets(state)) {
    if (state.landed?.has(n)) endTicket({ state, errOut, n, glyph: "✓" });
    else if (state.staged?.has(n)) endTicket({ state, errOut, n, glyph: "◌", detail: "not finished (its commits sit on afk/staging, not on main)" });
    else endTicket({ state, errOut, n, glyph: "◌", detail: `not finished (${stopReason || "the run ended"})` });
  }
}

export function failOpen({ state, errOut, detail }) {
  assert(typeof errOut.write === "function", `failOpen writes one ✘ line per open ticket through errOut.write, and the caller handed it ${typeof errOut?.write}, so a crashed loop would take the run down before the open tickets were ended`);
  assert(typeof detail === "string" && detail.length > 0, `failOpen ends every open ticket with the same ${JSON.stringify(detail)} as its reason, and an empty one leaves a ✘ line with nothing after it for a reader to act on`);
  for (const n of openTickets(state)) endTicket({ state, errOut, n, glyph: "✘", detail });
}

export function settleSessionBanner({ state, summary, before, action, outcome, errOut }) {
  if (action.mode !== "ticket") return;
  const { issue } = action.pick;
  const n = issue.number;
  assert(Number.isInteger(n), `settleSessionBanner ends the banner of the ticket this session ran, ${JSON.stringify(n)}, and a number that is not it leaves the ▶ line open after the session has already been judged`);
  assert(Number.isFinite(summary.failed) && Number.isFinite(before.failed), `settleSessionBanner decides the terminal glyph by comparing summary.failed (${JSON.stringify(summary.failed)}) against the count taken before the session (${JSON.stringify(before.failed)}), and either one not a number compares false, so a failed ticket keeps its open start`);
  if (summary.failed > before.failed) endTicket({ state, errOut, n, glyph: "✘", detail: outcome?.stopReason || "the session failed" });
  else if (summary.skipped > before.skipped) endTicket({ state, errOut, n, glyph: "⏸", detail: "commented, skipped" });
}

export function installExitFlush({ state, errOut }) {
  assert(typeof state === "object" && state !== null, `installExitFlush arms the exit handler against the loop record the exit funnel later disarms and flushes by hand, and it was handed ${typeof state}, so the signal path would end the run with the tickets still open`);
  assert(typeof errOut?.write === "function", `installExitFlush arms a handler whose only job is writing the open tickets' terminal lines, and the caller handed it ${typeof errOut?.write}, so the first signalled run would throw where a ✘ line was owed`);
  const banners = bannersOf(state);
  if (banners.detach) return;
  const onExit = () => {
    assert(state.banners === undefined || state.banners.open instanceof Map, `the exit handler flushes the open tickets out of state.banners.open, and the record carried ${typeof state.banners?.open} there, so a signalled run would end with the tickets it opened still unended`);
    assert(typeof errOut?.write === "function", `the exit handler is the last thing that runs before the process ends, and errOut.write is ${typeof errOut?.write}, so nothing could report that the open tickets went unended`);
    flushOpen({ state, errOut, stopReason: "the process was stopped before the ticket finished" });
  };
  process.on("exit", onExit);
  banners.detach = () => {
    process.off("exit", onExit);
    banners.detach = null;
  };
}

export function removeExitFlush(state) {
  assert(typeof state === "object" && state !== null, `removeExitFlush disarms the exit handler on the record the exit funnel then flushes by hand, and it was handed ${typeof state}, so a signalled run would flush the open tickets twice`);
  assert(state.banners === undefined || state.banners.open instanceof Map, `removeExitFlush disarms the handler that would have ended the tickets in state.banners.open, and the record carries ${typeof state.banners?.open} there, so the exit funnel's own flush would find them already gone or still open`);
  state.banners?.detach?.();
}
