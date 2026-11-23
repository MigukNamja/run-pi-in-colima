import { unlandedParked } from "./afkparked-lib.mjs";

export const pickState = () => ({ staged: new Set(), stagedReliance: new Map(), reportedSkips: new Set() });

export const stageTicket = (state, n) => state.staged.add(n);

export function revokeStaged(state, n, why, errOut) {
  if (!state.staged.delete(n)) return [];
  const dependents = [...state.stagedReliance].filter(([, blockers]) => blockers.has(n)).map(([d]) => d);
  for (const d of dependents) errOut.write(`AFK queue: #${d} was picked on staged #${n}, which is now ${why} — #${d}'s commits sit above a ticket that did not stay green.\n`);
  return dependents;
}

export function parkedTickets(root, state, errOut) {
  const parked = new Set(unlandedParked(root).flatMap((p) => [p.ticket, ...p.tickets]));
  for (const n of [...state.staged]) if (parked.has(n)) revokeStaged(state, n, "parked", errOut);
  return parked;
}

export function notePick(state, pick, skipped, errOut) {
  for (const [n, parkedRoot] of skipped) {
    if (state.reportedSkips.has(n)) continue;
    state.reportedSkips.add(n);
    errOut.write(`AFK queue: #${n} skipped — it depends on parked #${parkedRoot}.\n`);
  }
  if (pick.picked && pick.relied.length > 0) state.stagedReliance.set(pick.issue.number, new Set(pick.relied));
}

async function openBlockers(gh, number) {
  const raw = await gh(["api", `repos/{owner}/{repo}/issues/${number}/dependencies/blocked_by`]);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`blocked_by list for #${number} is not an array — gh API shape drifted`);
  return parsed.filter((b) => String(b?.state ?? "open").toLowerCase() === "open").map((b) => Number(b.number));
}

async function blockedVerdict(gh, number, sets, seen) {
  const { staged, parked } = sets;
  const open = (await openBlockers(gh, number)).sort((a, b) => Number(parked.has(b)) - Number(parked.has(a)));
  const relied = open.filter((b) => staged.has(b) && !parked.has(b));
  const unmet = open.find((b) => !relied.includes(b));
  if (unmet === undefined) return { pickable: true, parkedRoot: null, relied };
  if (parked.has(unmet)) return { pickable: false, parkedRoot: unmet, relied };
  if (seen.has(unmet)) return { pickable: false, parkedRoot: null, relied };
  seen.add(unmet);
  const upstream = await blockedVerdict(gh, unmet, sets, seen);
  return { pickable: false, parkedRoot: upstream.parkedRoot, relied };
}

export async function pickVerdict(gh, number, { blockedBy, staged, parked }) {
  if (blockedBy === 0) return { pickable: true, parkedRoot: null, relied: [] };
  if (staged.size === 0 && parked.size === 0) return { pickable: false, parkedRoot: null, relied: [] };
  return blockedVerdict(gh, number, { staged, parked }, new Set([number]));
}
