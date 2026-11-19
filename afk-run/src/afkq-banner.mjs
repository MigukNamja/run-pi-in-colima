export const BANNER_MARKER = "AFK» ";

const MODEL_TERMINAL = /AFK([⏸✘]) #(\d+)/g;
const bannersOf = (state) => (state.banners ??= { open: new Map(), detach: null });
const clean = (text) => String(text ?? "").replace(/[\r\n]+/g, " ").trim();
const line = (glyph, n, title, detail) => `${BANNER_MARKER}${glyph} ISSUE #${n} : ${clean(title) || "[title unresolved]"}${detail ? ` — ${detail}` : ""}\n`;

export function endTicket({ state, errOut, n, glyph, detail }) {
  const { open } = bannersOf(state);
  const entry = open.get(n);
  if (!entry) return false;
  open.delete(n);
  const modelSpoke = (glyph === "⏸" || glyph === "✘") && entry.modelTerminal;
  if (!modelSpoke) errOut.write(line(glyph, n, entry.title, detail));
  return true;
}

export function beginTicket({ state, errOut, n, title, attempt = 1, attempts = 1 }) {
  endTicket({ state, errOut, n, glyph: "✘", detail: "the previous attempt ended without a status" });
  bannersOf(state).open.set(n, { title, modelTerminal: false });
  errOut.write(line("▶", n, title, attempt > 1 ? `attempt ${attempt}/${attempts}` : ""));
}

export function settledAtPick({ state, errOut, n, title, glyph, detail }) {
  beginTicket({ state, errOut, n, title });
  endTicket({ state, errOut, n, glyph, detail });
}

export function closedByLauncher({ state, n }) {
  bannersOf(state).open.delete(n);
}

export function noteModelMarkers(state, event) {
  const { open } = bannersOf(state);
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
  return [...bannersOf(state).open.keys()];
}

export function flushOpen({ state, errOut, stopReason }) {
  for (const n of openTickets(state)) {
    if (state.landed?.has(n)) endTicket({ state, errOut, n, glyph: "✓" });
    else if (state.staged?.has(n)) endTicket({ state, errOut, n, glyph: "◌", detail: "not finished (its commits sit on afk/staging, not on main)" });
    else endTicket({ state, errOut, n, glyph: "◌", detail: `not finished (${stopReason || "the run ended"})` });
  }
}

export function failOpen({ state, errOut, detail }) {
  for (const n of openTickets(state)) endTicket({ state, errOut, n, glyph: "✘", detail });
}

export function settleSessionBanner({ state, summary, before, action, outcome, errOut }) {
  if (action.mode !== "ticket") return;
  const n = action.pick.issue.number;
  if (summary.failed > before.failed) endTicket({ state, errOut, n, glyph: "✘", detail: outcome?.stopReason || "the session failed" });
  else if (summary.skipped > before.skipped) endTicket({ state, errOut, n, glyph: "⏸", detail: "commented, skipped" });
}

export function installExitFlush({ state, errOut }) {
  const banners = bannersOf(state);
  if (banners.detach) return;
  const onExit = () => flushOpen({ state, errOut, stopReason: "the process was stopped before the ticket finished" });
  process.on("exit", onExit);
  banners.detach = () => {
    process.off("exit", onExit);
    banners.detach = null;
  };
}

export function removeExitFlush(state) {
  state.banners?.detach?.();
}
