import { refusalBlame, refusalNamedPaths } from "./afkblame.mjs";
import { relabelParkedTickets } from "./afkparkrelabel.mjs";
import { declineLine, parkDeclineStop } from "./afkparkdecline.mjs";
import { PARKED_REF_EXISTS, landParked, parkCandidateKind, parkable, parkedBranches, parkedRef, parkStrand, reconcileParking, repairBudgetSpent, strandTickets } from "./afkparked.mjs";

async function announce({ gh, root, rec, file, errOut }) {
  const filed = await file({ gh, root, kind: rec.kind, detail: rec.detail, rejected: null, repairFailures: 0, errOut, parked: rec }).catch(() => null);
  try {
    await gh(["issue", "edit", String(rec.ticket), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
  } catch (e) {
    errOut.write(`AFK queue: relabeling #${rec.ticket} ready-for-human failed — ${e?.message ?? e}; the parked ref keeps it out of the pick.\n`);
  }
  errOut.write(`AFK queue: #${rec.ticket}'s own commits are unlandable (${rec.kind}) — parked on ${rec.ref} (start ${String(rec.startTip).slice(0, 7)}, tip ${rec.parkedTip.slice(0, 7)}); ${filed?.number ? `bug #${filed.number} ${filed.status}` : "bug not filed"}; afk/staging is back at its pre-session tip.\n`);
}

function noteSpentDecline({ budgetSpent, errOut, line }) {
  if (budgetSpent) errOut.write(declineLine(line));
  return null;
}

export async function parkOwnStrand({ gh, root, ticket, sync, startTip, file, errOut, budgetSpent = false, declined = {} }) {
  let rec = null;
  try {
    const blame = refusalBlame({ root, startTip, refusal: sync });
    if (!parkable({ verdict: blame.verdict, kind: sync.kind, budgetSpent })) return noteSpentDecline({ budgetSpent, errOut, line: { ticket, kind: sync.kind, blame, startTip, declined } });
    const r = parkStrand({ root, ticket, kind: sync.kind, startTip, detail: sync.detail });
    if (!r.parked) errOut.write(`AFK queue: parking #${ticket} refused (${r.why}) — fail closed, the strand stays on afk/staging.\n`);
    if (r.why === PARKED_REF_EXISTS) return { breach: true, ticket, ref: parkedRef(ticket) };
    rec = r.parked ? r : null;
    if (!rec) declined.reason = `parking refused: ${r.why}`;
  } catch (e) {
    declined.reason = `classifying the refusal failed: ${e?.message ?? e}`;
    errOut.write(`AFK queue: classifying the refusal for parking failed (${e?.message ?? e}) — fail closed, nothing moved.\n`);
  }
  if (rec) await announce({ gh, root, rec, file, errOut });
  return rec;
}

export async function reconcileParkedStartup({ gh, root, file, errOut }) {
  let rec = null;
  try {
    rec = reconcileParking(root);
  } catch (e) {
    errOut.write(`AFK queue: reconciling the parking journal failed (${e?.message ?? e}) — it retries at the next startup.\n`);
  }
  if (!rec) return relabelParkedTickets({ gh, root, errOut });
  errOut.write(`AFK queue: the parking journal for #${rec.ticket} was ${rec.outcome} at startup.\n`);
  if (rec.outcome === "completed") await announce({ gh, root, rec: { ...rec, ref: rec.ref }, file, errOut });
  await relabelParkedTickets({ gh, root, errOut });
}

export async function landParkedReporting({ gh, root, ticket, syncArgs, findBugs, bugFor }) {
  const tip = parkedBranches(root).find((p) => p.ticket === ticket)?.tip;
  const res = await landParked({ root, ticket, syncArgs });
  if (res.outcome !== "refused" || !tip) return res;
  const bug = bugFor(await findBugs(gh), tip, root, true);
  const body = `The parked landing of ${res.ref} was refused against current main (${res.kind}) — never auto-resolved; the branch is untouched:\n\n${String(res.detail ?? "").slice(-1500)}`;
  if (bug) await gh(["issue", "comment", String(bug.number), "--body", body]);
  return res;
}

export function hostEnvironmentalRefusal(kind, detail = "") {
  if (kind === "capability") return refusalNamedPaths(detail).length === 0;
  return ["preflight", "plumbing", "unknown"].includes(kind ?? "unknown");
}

export const strandBase = (state, startTip) => (state.ticketStartTip === undefined ? startTip : state.ticketStartTip) ?? null;

export function noteStrand(state, ticket, startTip, errOut) {
  if (state.strand || !Number.isInteger(ticket)) return;
  state.strand = { ticket, startTip: startTip ?? null };
  errOut?.write(`AFK queue: strand base recorded — #${ticket} from ${startTip ? startTip.slice(0, 7) : "none"}.\n`);
}

export function startupStrandOwner(root) {
  const { tickets, allPrefixed } = strandTickets(root);
  return tickets.length === 1 && allPrefixed ? { ticket: tickets[0], startTip: null } : null;
}

const SETTLED = { repairFailures: 0, carriedFailures: 0, strand: null, lastRefusal: null, repairExtraUsed: false, repairPending: false, repairBugNumber: null, resyncPending: false, pendingAbsorb: false, absorbUsed: false, retryAction: null, retryAttempts: 0, lastRejection: null, consecutiveFailures: 0, consecutiveRefusals: 0, refusalStopReason: null };

export async function parkSpentStrand({ gh, root, state, sync, failures, file, errOut }) {
  if (!repairBudgetSpent(failures + state.carriedFailures) || !parkCandidateKind(sync.kind)) return null;
  if (!state.strand) {
    errOut.write("AFK queue: the repair budget is spent but the strand has no recorded owner ticket — not parked; the merge-blocked bug stands.\n");
    return null;
  }
  const { ticket, startTip } = state.strand;
  const foreign = strandTickets(root, startTip).tickets.filter((n) => n !== ticket);
  if (foreign.length > 0) {
    errOut.write(`AFK queue: the repair budget is spent but the strand also carries ${foreign.map((n) => `#${n}`).join(", ")} — not parked (fail closed); the merge-blocked bug stands.\n`);
    return { decline: { ticket, kind: sync.kind, reason: `the strand also carries ${foreign.map((n) => `#${n}`).join(", ")}` } };
  }
  const declined = {};
  const rec = await parkOwnStrand({ gh, root, ticket, sync, startTip, file, errOut, budgetSpent: true, declined });
  if (rec && !rec.breach) Object.assign(state, SETTLED);
  return rec ?? { decline: { ticket, kind: sync.kind, reason: declined.reason ?? "parking declined" } };
}

export async function earlyRefusalOutcome({ turn, state, summary, refusal, failures, file }) {
  if (hostEnvironmentalRefusal(refusal.kind, refusal.detail)) {
    summary.failed++;
    const stopReason = `sync refused (${refusal.kind ?? "unknown"}) — a host-environmental refusal no ticket caused; the night stops here with every ticket untouched`;
    turn.errOut.write(`AFK queue: ${stopReason}.\n`);
    return { next: "stop", stopReason, exitCode: 1 };
  }
  const rec = await parkSpentStrand({ gh: turn.ghFn, root: turn.root, state, sync: refusal, failures, file, errOut: turn.errOut });
  if (!rec) return null;
  if (rec.decline) return parkDeclineStop({ turn, state, summary, decline: rec.decline, failures });
  if (rec.breach) return parkBreachStop({ turn, summary, rec });
  turn.night.parkedTonight.push(rec.ticket);
  summary.skipped++;
  return { next: "continue" };
}

function parkBreachStop({ turn, summary, rec }) {
  summary.failed++;
  const stopReason = `${rec.ref} already exists for #${rec.ticket} — the park was refused and nothing was overwritten; land or delete that ref, then rerun`;
  turn.errOut.write(`AFK queue: ${stopReason}.\n`);
  return { next: "stop", stopReason: `parked ref ${PARKED_REF_EXISTS}: ${stopReason}`, exitCode: 1 };
}

export async function parkedOutcome({ sync, ticket, turn, startTip, state, summary, file }) {
  if (sync.outcome !== "refused" || ticket === null) return null;
  const base = strandBase(state, startTip);
  noteStrand(state, ticket, base, turn.errOut);
  const rec = await parkOwnStrand({ gh: turn.ghFn, root: turn.root, ticket, sync, startTip: base, file, errOut: turn.errOut });
  if (!rec) return null;
  if (rec.breach) return parkBreachStop({ turn, summary, rec });
  state.lastRefusal = null;
  turn.night.parkedTonight.push(rec.ticket);
  if (state.strand?.ticket === rec.ticket) state.strand = null;
  summary.skipped++;
  return { next: "continue" };
}

export async function seedStartupStrand({ root, state, carried }) {
  const owner = startupStrandOwner(root);
  if (!owner) return;
  state.strand = owner;
  state.carriedFailures = await carried().catch(() => 0);
}

export function parkedReportLines({ root, tonight }) {
  const parked = parkedBranches(root);
  if (parked.length === 0) return ["none"];
  return parked.map((p) => `- #${p.ticket} — \`${p.ref}\` at ${p.tip.slice(0, 7)} — ${tonight.includes(p.ticket) ? "new tonight" : "carried"}`);
}
