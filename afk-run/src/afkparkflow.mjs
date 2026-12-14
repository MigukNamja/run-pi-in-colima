import assert from "node:assert/strict";
import { refusalBlame, refusalNamedPaths } from "./afkblame.mjs";
import { relabelParkedTickets } from "./afkparkrelabel.mjs";
import { declineLine, parkDeclineStop } from "./afkparkdecline.mjs";
import { settled } from "./afkq/afkq-summary.mjs";
import { MAX_CONSECUTIVE_PARKS, PARKED_REF_EXISTS, landParked, parkCandidateKind, parkable, parkedBranches, parkedRef, parkStrand, reconcileParking, parkedStrandTickets } from "./afkparked-lib.mjs";

async function announce({ gh, root, rec, file, errOut }) {
  assert(typeof errOut?.write === "function", `announce tells the operator on ${JSON.stringify(rec?.ref)} where the unlandable strand was parked, and without a writer the strand moves with no line saying so`);
  assert(typeof rec?.parkedTip === "string", `announce prints the parked tip ${JSON.stringify(rec?.parkedTip)} as the short sha an operator checks the ref against, and a tip that is not a sha fails the announcement after the relabel already happened`);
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
  assert(typeof ticket === "number", `attemptPark parks the strand of #${JSON.stringify(ticket)}, and a ticket that is not a number parks a strand no ticket owns`);
  assert(typeof root === "string", `attemptPark asks git in ${JSON.stringify(root)} whose refusal it is, and a cwd that is not the repository parks work the session did not cause`);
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
  assert(typeof errOut?.write === "function", `parkOwnStrand parks #${JSON.stringify(ticket)} and reports the outcome on ${JSON.stringify(root)}, and a writer that is not a writer parks a strand silently`);
  assert(declined === null || declined === undefined || typeof declined === "object", `parkOwnStrand records why it declined on ${JSON.stringify(declined)}, and a record it cannot write to leaves the caller with a refusal it cannot explain`);
  const res = attemptPark({ root, ticket, sync, startTip, errOut, budgetSpent });
  if (res.declinedReason) declined.reason = res.declinedReason;
  if (res.breach) return res.breach;
  if (res.rec) await announce({ gh, root, rec: res.rec, file, errOut });
  return res.rec;
}

export async function reconcileParkedStartup({ gh, root, file, errOut }) {
  assert(typeof gh === "function", `reconcileParkedStartup relabels every parked ticket through ${typeof gh}, and a tracker that is not callable leaves a parked ticket labelled ready-for-agent and picked again`);
  assert(typeof errOut?.write === "function", `reconcileParkedStartup reports the parking journal on ${JSON.stringify(root)}, and a writer that is not a writer reconciles the journal without saying what it found`);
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
  assert(typeof gh === "function", `landParkedReporting comments the refusal on the parked strand's bug through ${typeof gh}, and a tracker that is not callable loses the only record of why the landing was refused`);
  assert(typeof root === "string", `landParkedReporting reads the parked branches in ${JSON.stringify(root)}, and a path that is not the repository finds no tip and reports nothing`);
  const tip = parkedBranches(root).find((p) => p.ticket === ticket)?.tip;
  const res = await landParked({ root, ticket, syncArgs });
  if (res.outcome !== "refused" || !tip) return res;
  const bug = bugFor(await findBugs(gh), tip, root, true);
  const body = `The parked landing of ${res.ref} was refused against current main (${res.kind}) — never auto-resolved; the branch is untouched:\n\n${String(res.detail ?? "").slice(-1500)}`;
  if (bug) await gh(["issue", "comment", String(bug.number), "--body", body]);
  return res;
}

export function hostEnvironmentalRefusal(kind, detail = "") {
  assert(kind === null || kind === undefined || typeof kind === "string", `hostEnvironmentalRefusal is asked whether the boundary refused for ${JSON.stringify(kind)}, and a kind that is not text stops the night under a reason no operator can match to a refusal`);
  assert(detail === null || detail === undefined || typeof detail === "string", `hostEnvironmentalRefusal mines the refusal text ${JSON.stringify(String(detail).slice(0, 40))} for a named path, and a detail that is not text answers environmental for a refusal a session caused`);
  if (kind === "capability") return refusalNamedPaths(detail).length === 0;
  return ["preflight", "plumbing", "unknown"].includes(kind ?? "unknown");
}

export const strandBase = (state, startTip) => {
  assert(state === null || typeof state === "object", `strandBase reads the strand's own base off ${JSON.stringify(state)}, and a state that is not a record blames the session's tip instead of the strand it started from`);
  assert(startTip === null || startTip === undefined || typeof startTip === "string", `strandBase falls back to the start tip ${JSON.stringify(startTip)} when the night recorded no strand base of its own, and a base that is not a sha blames a range git cannot read`);
  return (state.ticketStartTip === undefined ? startTip : state.ticketStartTip) ?? null;
};

export function noteStrand(state, ticket, startTip, errOut) {
  assert(state === null || state === undefined || typeof state === "object", `noteStrand records the strand the night is working on ${JSON.stringify(state)}, and a state that is not a record loses the base the blame is measured from`);
  assert(startTip === null || startTip === undefined || typeof startTip === "string", `noteStrand records the strand's base as ${JSON.stringify(startTip)}, and a base that is not a sha leaves the session's commits out of every later blame`);
  if (state.strand || !Number.isInteger(ticket)) return;
  state.strand = { ticket, startTip: startTip ?? null };
  errOut?.write(`AFK queue: strand base recorded — #${ticket} from ${startTip ? startTip.slice(0, 7) : "none"}.\n`);
}

export function startupStrandOwner(root) {
  assert(typeof root === "string", `startupStrandOwner lists the parked strands in ${JSON.stringify(root)}, and a path that is not the repository answers no parked strand`);
  const { tickets, allPrefixed } = parkedStrandTickets(root);
  assert(Array.isArray(tickets), `startupStrandOwner reads ${typeof tickets} parked strands to find the one that owns this checkout, and a list that is not an array hands the night a strand nobody parked`);
  return tickets.length === 1 && allPrefixed ? { ticket: tickets[0], startTip: null } : null;
}

export const SETTLED = settled();

export async function parkSpentStrand({ gh, root, state, sync, budgetSpent, file, errOut }) {
  assert(typeof errOut?.write === "function", `parkSpentStrand parks the strand the spent budget belongs to and says so on ${JSON.stringify(root)}, and a writer that is not a writer parks it silently`);
  assert(typeof sync?.kind === "string" || sync?.kind === undefined, `parkSpentStrand parks on the refusal the boundary called ${JSON.stringify(sync?.kind)}, and a kind that is neither text nor absent parks a strand for a refusal it cannot name`);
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
  assert(typeof refusal === "object" && refusal !== null, `earlyRefusalOutcome stops the night on the refusal ${JSON.stringify(refusal?.kind)}, and a refusal that is not a record parks a strand against no kind`);
  assert(Number.isInteger(summary?.failed), `earlyRefusalOutcome charges the night with ${JSON.stringify(summary?.failed)} failures before it parks, and a counter that is not a number never stops a night that is failing`);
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
  assert(Number.isInteger(summary?.skipped), `parkedContinue tallies the strand as ${JSON.stringify(summary?.skipped)} skipped, and a counter that is not a number reads a park the night did not have`);
  assert(Number.isInteger(state.consecutiveParks) || state.consecutiveParks === undefined, `parkedContinue weighs ${JSON.stringify(state.consecutiveParks)} consecutive parks against ${MAX_CONSECUTIVE_PARKS}, and a count that is not a number never stops a night that keeps parking`);
  const parkedTonight = turn.night.parkedTonight;
  parkedTonight.push(rec.ticket);
  summary.skipped++;
  state.consecutiveParks = (state.consecutiveParks ?? 0) + 1;
  if (state.consecutiveParks < MAX_CONSECUTIVE_PARKS) return { next: "continue" };
  const stopReason = `${MAX_CONSECUTIVE_PARKS} strands in a row were parked — something systemic is likely wrong, so the night stops here with ${parkedTonight.map((n) => `#${n}`).join(", ")} parked and afk/staging clean`;
  turn.errOut.write(`AFK queue: ${stopReason}.\n`);
  return { next: "stop", stopReason, exitCode: 1 };
}

function parkBreachStop({ turn, summary, rec }) {
  assert(Number.isInteger(summary?.failed), `parkBreachStop charges the night with ${JSON.stringify(summary?.failed)} failures for the ref it could not overwrite, and a counter that is not a number leaves the operator without the count`);
  assert(typeof rec?.ref === "string", `parkBreachStop tells the operator to land or delete ${JSON.stringify(rec?.ref)}, and a ref that is not a name sends them looking for a branch that does not exist`);
  summary.failed++;
  const stopReason = `${rec.ref} already exists for #${rec.ticket} — the park was refused and nothing was overwritten; land or delete that ref, then rerun`;
  turn.errOut.write(`AFK queue: ${stopReason}.\n`);
  return { next: "stop", stopReason: `parked ref ${PARKED_REF_EXISTS}: ${stopReason}`, exitCode: 1 };
}

export async function parkedOutcome({ sync, ticket, turn, startTip, state, summary, file }) {
  assert(ticket === null || Number.isInteger(ticket), `parkedOutcome parks the strand of #${JSON.stringify(ticket)}, and a ticket that is neither a number nor absent parks a strand no ticket owns`);
  assert(typeof sync?.outcome === "string", `parkedOutcome answers only a landing the boundary reported as ${JSON.stringify(sync?.outcome)}, and an outcome it cannot read parks a strand that landed`);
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
  assert(typeof root === "string", `seedStartupStrand looks for the strand this checkout owns in ${JSON.stringify(root)}, and a path that is not the repository seeds a strand no one parked`);
  assert(state === null || state === undefined || typeof state === "object", `seedStartupStrand writes the strand owner onto ${JSON.stringify(state)}, and a state that is not a record drops the owner the next refusal blames`);
  const owner = startupStrandOwner(root);
  if (owner) state.strand = owner;
}

export function parkedReportLines({ root, tonight }) {
  assert(typeof root === "string", `parkedReportLines lists the parked strands in ${JSON.stringify(root)}, and a path that is not the repository reports a night that parked nothing`);
  assert(Array.isArray(tonight), `parkedReportLines marks ${typeof tonight} of the parked strands new tonight, and a list that is not an array marks every strand as carried`);
  const parked = parkedBranches(root);
  if (parked.length === 0) return ["none"];
  return parked.map((p) => `- #${p.ticket} — \`${p.ref}\` at ${p.tip.slice(0, 7)} — ${tonight.includes(p.ticket) ? "new tonight" : "carried"}`);
}
