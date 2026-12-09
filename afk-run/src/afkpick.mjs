import assert from "node:assert";
import { unlandedParked } from "./afkparked-lib.mjs";

const blockedWalkCap = 1000;

export const pickState = () => {
  const state = { staged: new Set(), stagedReliance: new Map(), reportedSkips: new Set() };
  assert(state.staged instanceof Set, `pickState's staged is ${typeof state.staged}, not a Set — stageTicket and revokeStaged track tickets by Set membership`);
  assert(state.stagedReliance instanceof Map, `pickState's stagedReliance is ${typeof state.stagedReliance}, not a Map — notePick records which staged ticket a pick relied on`);
  return state;
};

export const stageTicket = (state, n) => {
  assert(state?.staged instanceof Set, `stageTicket stages into a Set, got ${typeof state?.staged} — pass pickState()'s state`);
  assert(Number.isInteger(n) && n > 0, `stageTicket stages issue #${JSON.stringify(n)} — issue numbers are positive integers`);
  return state.staged.add(n);
};

export function revokeStaged(state, n, why, errOut) {
  assert(state?.staged instanceof Set && state?.stagedReliance instanceof Map, `revokeStaged removes from a staged Set and reads a reliance Map, got ${typeof state?.staged} and ${typeof state?.stagedReliance} — pass pickState()'s state`);
  assert(typeof why === "string" && why !== "", `revokeStaged tells errOut the ticket is ${JSON.stringify(why)} — callers name the reason, like "parked" or "red"`);
  if (!state.staged.delete(n)) return [];
  const dependents = [...state.stagedReliance].filter(([, blockers]) => blockers.has(n)).map(([d]) => d);
  assert(dependents.every((d) => Number.isInteger(d)), `revokeStaged reports dependents by issue number, got ${dependents.map((d) => typeof d).join(",")} — stagedReliance keys are issue numbers`);
  for (const d of dependents) errOut.write(`AFK queue: #${d} was picked on staged #${n}, which is now ${why} — #${d}'s commits sit above a ticket that did not stay green.\n`);
  return dependents;
}

export function parkedTickets(root, state, errOut) {
  assert(state?.staged instanceof Set, `parkedTickets revokes from a staged Set, got ${typeof state?.staged} — pass pickState()'s state`);
  assert(typeof errOut?.write === "function", `parkedTickets reports each revocation to errOut — pass a stream with write`);
  const parked = new Set(unlandedParked(root).flatMap((p) => [p.ticket, ...p.tickets]));
  assert(parked instanceof Set && [...parked].every((n) => typeof n === "number"), `parkedTickets lists parked tickets by number, got ${[...parked].map((n) => typeof n).join(",") || "none"} — parked branches name the tickets they carry`);
  for (const n of [...state.staged]) if (parked.has(n)) revokeStaged(state, n, "parked", errOut);
  return parked;
}

export function notePick(state, pick, skipped, errOut) {
  assert(state?.reportedSkips instanceof Set && state?.stagedReliance instanceof Map, `notePick records skips in a reportedSkips Set and reliance in a stagedReliance Map, got ${typeof state?.reportedSkips} and ${typeof state?.stagedReliance} — pass pickState()'s state`);
  assert(typeof pick?.picked === "boolean", `notePick needs the pick's verdict, picked is ${typeof pick?.picked} — pass pickNext()'s result`);
  for (const [n, parkedRoot] of skipped) {
    if (state.reportedSkips.has(n)) continue;
    state.reportedSkips.add(n);
    errOut.write(`AFK queue: #${n} skipped — it depends on parked #${parkedRoot}.\n`);
  }
  if (pick.picked && pick.relied.length > 0) state.stagedReliance.set(pick.issue.number, new Set(pick.relied));
}

async function openBlockers(gh, number) {
  assert(typeof gh === "function", `openBlockers asks gh for a ticket's dependencies, gh is ${typeof gh} — pass the queue's gh runner`);
  assert(Number.isInteger(number) && number > 0, `openBlockers looks up issue #${JSON.stringify(number)} — issue numbers are positive integers`);
  const raw = await gh(["api", `repos/{owner}/{repo}/issues/${number}/dependencies/blocked_by`]);
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`blocked_by list for #${number} is not an array — gh API shape drifted`);
  const open = parsed.filter((b) => String(b?.state ?? "open").toLowerCase() === "open").map((b) => Number(b.number));
  assert(open.every((b) => Number.isInteger(b)), `openBlockers maps blockers to issue numbers, got ${open.map((b) => typeof b).join(",")} — blocked_by entries carry a number`);
  return open;
}

async function blockedVerdict(gh, number, sets) {
  const { staged, parked } = sets;
  assert(Number.isInteger(number) && number > 0, `blockedVerdict walks up from issue #${JSON.stringify(number)} — issue numbers are positive integers`);
  assert(staged instanceof Set && parked instanceof Set, `blockedVerdict weighs blockers against a staged Set and a parked Set, got ${typeof staged} and ${typeof parked} — pickVerdict passes the queue's sets`);
  const seen = new Set([number]);
  for (let walk = 0; walk < blockedWalkCap; walk++) {
    const open = (await openBlockers(gh, number)).sort((a, b) => Number(parked.has(b)) - Number(parked.has(a)));
    const relied = open.filter((b) => staged.has(b) && !parked.has(b));
    const unmet = open.find((b) => !relied.includes(b));
    if (unmet === undefined) return { pickable: true, parkedRoot: null, relied };
    if (parked.has(unmet)) return { pickable: false, parkedRoot: unmet, relied };
    if (seen.has(unmet)) return { pickable: false, parkedRoot: null, relied };
    seen.add(unmet);
    number = unmet;
  }
  return { pickable: false, parkedRoot: null, relied: [] };
}

export async function pickVerdict(gh, number, { blockedBy, staged, parked }) {
  assert(Number.isInteger(number) && number > 0, `pickVerdict rules on issue #${JSON.stringify(number)} — issue numbers are positive integers`);
  assert(Number.isInteger(blockedBy) && blockedBy >= 0, `pickVerdict's blockedBy count is ${JSON.stringify(blockedBy)} — ghBlockedBy passes the open-blocker count it fetched`);
  if (blockedBy === 0) return { pickable: true, parkedRoot: null, relied: [] };
  if (staged.size === 0 && parked.size === 0) return { pickable: false, parkedRoot: null, relied: [] };
  return blockedVerdict(gh, number, { staged, parked });
}
