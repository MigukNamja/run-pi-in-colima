import { refusalBlame, refusalNamedPaths } from "./afkblame.mjs";
import { relabelParkedTickets } from "./afkparkrelabel.mjs";
import { declineLine, parkDeclineStop } from "./afkparkdecline.mjs";
import { MAX_CONSECUTIVE_PARKS, PARKED_REF_EXISTS, landParked, parkCandidateKind, parkable, parkedBranches, parkedRef, parkStrand, reconcileParking, strandTickets } from "./afkparked-lib.mjs";

async function announce({ gh, root, rec, file, errOut }) {
  const filed = await file({ gh, root, kind: rec.kind, detail: rec.detail, rejected: null, repairFailures: 0, errOut, parked: rec }).catch(() => null);
  for (const n of new Set([rec.ticket, ...(rec.tickets ?? [])])) {
    try {
      await gh(["issue", "edit", String(n), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
    } catch (e) {
      errOut.write(`AFK queue: relabeling #${n} ready-for-human failed — ${e?.message ?? e}; the parked ref keeps it out of the pick.\n`);
    }
  }
  errOut.write(`AFK queue: #${rec.ticket}'s own commits are unlandable (${rec.kind}) — parked on ${rec.ref} (start ${String(rec.startTip).slice(0, 7)}, tip ${rec.parkedTip.slice(0, 7)}); ${filed?.number ? `bug #${filed.number} ${filed.status}` : "bug not filed"}; afk/staging is back at its pre-session tip.\n`);
}

function attemptPark({ root, ticket, sync, startTip, errOut, budgetSpent }) {
  const out = { rec: null, breach: null, declinedReason: null };
  try {
    const blame = refusalBlame({ root, startTip, refusal: sync });
    if (!parkable({ verdict: blame.verdict, kind: sync.kind, budgetSpent })) {
      const declined = {};
      if (budgetSpent) errOut.write(declineLine({ ticket, kind: sync.kind, blame, startTip, declined }));
      return { ...out, declinedReason: declined.reason ?? null };
    }
    const r = parkStrand({ root, ticket, kind: sync.kind, startTip, detail: sync.detail });
    if (!r.parked) errOut.write(`AFK queue: parking #${ticket} refused (${r.why}) — fail closed, the strand stays on afk/staging.\n`);
    if (r.why === PARKED_REF_EXISTS) return { ...out, breach: { breach: true, ticket, ref: parkedRef(ticket) } };
    return r.parked ? { ...out, rec: r } : { ...out, declinedReason: `parking refused: ${r.why}` };
  } catch (e) {
    errOut.write(`AFK queue: classifying the refusal for parking failed (${e?.message ?? e}) — fail closed, nothing moved.\n`);
    return { ...out, declinedReason: `classifying the refusal failed: ${e?.message ?? e}` };
  }
}

export async function parkOwnStrand({ gh, root, ticket, sync, startTip, file, errOut, budgetSpent = false, declined = {} }) {
  const res = attemptPark({ root, ticket, sync, startTip, errOut, budgetSpent });
  if (res.declinedReason) declined.reason = res.declinedReason;
  if (res.breach) return res.breach;
  if (res.rec) await announce({ gh, root, rec: res.rec, file, errOut });
  return res.rec;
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

export const SETTLED = { repairFailures: 0, strand: null, lastRefusal: null, repairSessions: 0, repairPending: false, repairBugNumber: null, resyncPending: false, pendingAbsorb: false, absorbUsed: false, retryAction: null, retryAttempts: 0, lastRejection: null, consecutiveFailures: 0, consecutiveRefusals: 0, refusalStopReason: null };

export async function parkSpentStrand({ gh, root, state, sync, budgetSpent, file, errOut }) {
  if (!budgetSpent || !parkCandidateKind(sync.kind)) return null;
  if (!state.strand) {
    errOut.write("AFK queue: the repair budget is spent but the strand has no recorded owner ticket — not parked; the merge-blocked bug stands.\n");
    return null;
  }
  const { ticket, startTip } = state.strand;
  const declined = {};
  const rec = await parkOwnStrand({ gh, root, ticket, sync, startTip, file, errOut, budgetSpent: true, declined });
  if (rec && !rec.breach) Object.assign(state, SETTLED);
  return rec ?? { decline: { ticket, kind: sync.kind, reason: declined.reason ?? "parking declined" } };
}

export async function earlyRefusalOutcome({ turn, state, summary, refusal, budgetSpent, file }) {
  if (hostEnvironmentalRefusal(refusal.kind, refusal.detail)) {
    summary.failed++;
    const stopReason = `sync refused (${refusal.kind ?? "unknown"}) — a host-environmental refusal no ticket caused; the night stops here with every ticket untouched`;
    turn.errOut.write(`AFK queue: ${stopReason}.\n`);
    return { next: "stop", stopReason, exitCode: 1 };
  }
  const rec = await parkSpentStrand({ gh: turn.ghFn, root: turn.root, state, sync: refusal, budgetSpent, file, errOut: turn.errOut });
  if (!rec) return null;
  if (rec.decline) return parkDeclineStop({ turn, state, summary, decline: rec.decline });
  if (rec.breach) return parkBreachStop({ turn, summary, rec });
  return parkedContinue({ turn, state, summary, rec });
}

export function parkedContinue({ turn, state, summary, rec }) {
  turn.night.parkedTonight.push(rec.ticket);
  summary.skipped++;
  state.consecutiveParks = (state.consecutiveParks ?? 0) + 1;
  if (state.consecutiveParks < MAX_CONSECUTIVE_PARKS) return { next: "continue" };
  const stopReason = `${MAX_CONSECUTIVE_PARKS} strands in a row were parked — something systemic is likely wrong, so the night stops here with ${turn.night.parkedTonight.map((n) => `#${n}`).join(", ")} parked and afk/staging clean`;
  turn.errOut.write(`AFK queue: ${stopReason}.\n`);
  return { next: "stop", stopReason, exitCode: 1 };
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
  Object.assign(state, SETTLED);
  return parkedContinue({ turn, state, summary, rec });
}

export function seedStartupStrand({ root, state }) {
  const owner = startupStrandOwner(root);
  if (owner) state.strand = owner;
}

export function parkedReportLines({ root, tonight }) {
  const parked = parkedBranches(root);
  if (parked.length === 0) return ["none"];
  return parked.map((p) => `- #${p.ticket} — \`${p.ref}\` at ${p.tip.slice(0, 7)} — ${tonight.includes(p.ticket) ? "new tonight" : "carried"}`);
}
