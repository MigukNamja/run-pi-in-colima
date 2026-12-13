import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { STALE_MS_DEFAULT, lockAgeMs, readHolder } from "./afklock.mjs";
import { STAGING_BRANCH, endOfRunSync } from "./afksync.mjs";

export const PARKED_PREFIX = "afk/parked/";
export const parkedRef = (ticket) => `${PARKED_PREFIX}${ticket}`;
const PARKABLE_KINDS = new Set(["untraceable", "capability"]);
const BUDGET_PARKABLE_KINDS = new Set(["suite", "shape", "coverage"]);
export const REPAIR_BUDGET = 2;
export const MAX_CONSECUTIVE_PARKS = 3;
const ABSENT = "0".repeat(40);
export const PARKED_REF_EXISTS = "a parked ref for this ticket already exists";

export const repairSessionsLeft = (used) => (used ?? 0) < REPAIR_BUDGET;

export const parkCandidateKind = (kind) => PARKABLE_KINDS.has(kind) || BUDGET_PARKABLE_KINDS.has(kind);

export const parkable = ({ verdict, kind, budgetSpent = false }) =>
  verdict === "own" && (PARKABLE_KINDS.has(kind) || (budgetSpent && BUDGET_PARKABLE_KINDS.has(kind)));

function git(root, args) {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

const rev = (root, ref) => git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${ref}`]);
const isAncestor = (root, a, b) => git(root, ["merge-base", "--is-ancestor", a, b]) !== null;
const journalPath = (root) => join(resolve(root), ".sandcastle", "afk.parked.json");

function readJournal(root) {
  try {
    return JSON.parse(readFileSync(journalPath(root), "utf8"));
  } catch {
    return null;
  }
}

function writeJournal(root, rec) {
  assert(rec !== null && typeof rec === "object", `writeJournal stores ${JSON.stringify(rec)} as the record a crashed park is reconciled from, and a non-object leaves a record with no ticket or tip to reconcile`);
  assert(typeof root === "string" && root.length > 0, `writeJournal puts the park journal under ${JSON.stringify(root)}, and an empty root resolves it against the process's working directory — the journal would describe a park in a tree that is not the one being parked`);
  const path = journalPath(root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

const clearJournal = (root) => rmSync(journalPath(root), { force: true });

function moveStaging(root, { startTip, expectedTip }) {
  assert(typeof expectedTip === "string" && expectedTip.length > 0, `moveStaging moves afk/staging only if it is still at ${JSON.stringify(expectedTip)}, and that old value is the whole safety of the move — without it a concurrent move would be overwritten instead of refused`);
  assert(startTip === null || startTip === undefined || typeof startTip === "string", `moveStaging treats an absent start tip (${JSON.stringify(startTip)}) as "delete the branch", and anything else would be handed to update-ref as a commit to move to`);
  const ref = `refs/heads/${STAGING_BRANCH}`;
  if (git(root, startTip ? ["update-ref", ref, startTip, expectedTip] : ["update-ref", "-d", ref, expectedTip]) === null) {
    throw new Error(`${STAGING_BRANCH} no longer at ${expectedTip.slice(0, 7)} — a concurrent move refused the park`);
  }
}

export function parkedBranches(root) {
  const out = git(root, ["for-each-ref", "--format=%(refname:short) %(objectname)", `refs/heads/${PARKED_PREFIX}`]) ?? "";
  return out
    .split("\n")
    .map((line) => line.match(/^afk\/parked\/(\d+) ([0-9a-f]{40})$/))
    .filter(Boolean)
    .map((m) => ({ ticket: Number(m[1]), ref: `${PARKED_PREFIX}${m[1]}`, tip: m[2], tickets: strandTickets(root, "HEAD", m[2]).tickets }));
}

export function strandTickets(root, base = "HEAD", tip = STAGING_BRANCH) {
  const out = git(root, ["log", "--reverse", "--format=%s", `${base ?? "HEAD"}..${tip}`]) ?? "";
  const subjects = out.split("\n").filter(Boolean);
  const numbers = subjects.map((line) => line.match(/^#(\d+):/)?.[1]).map((n) => (n === undefined ? null : Number(n)));
  return { tickets: [...new Set(numbers.filter((n) => n !== null))], allPrefixed: subjects.length > 0 && numbers.every((n) => n !== null) };
}

export const unlandedParked = (root) => parkedBranches(root).filter((p) => !isAncestor(root, p.tip, "HEAD"));

const stagingCheckedOut = (root) => (git(root, ["worktree", "list", "--porcelain"]) ?? "").split("\n").includes(`branch refs/heads/${STAGING_BRANCH}`);

function tipRefusal({ root, ticket, startTip, tip }) {
  if (!Number.isInteger(ticket) || ticket <= 0) return "no ticket owns the strand";
  if (!tip || isAncestor(root, tip, "HEAD")) return "nothing is stranded";
  if (startTip && (startTip === tip || !isAncestor(root, startTip, tip))) return "the start tip is not behind the tip";
  return null;
}

function stateRefusal({ root, ticket }) {
  if (stagingCheckedOut(root)) return `${STAGING_BRANCH} is checked out in a worktree`;
  if (rev(root, parkedRef(ticket))) return PARKED_REF_EXISTS;
  if (readJournal(root)) return "a parking for this ticket is already recorded";
  return null;
}

const planRefusal = (args) => tipRefusal(args) ?? stateRefusal(args);

function parkPlan({ root, ticket, kind, startTip, detail }) {
  assert(typeof root === "string" && root.length > 0, `parkPlan reads the stranded tip out of ${JSON.stringify(root)}, and an empty root plans the park against whatever tree the process sits in`);
  assert(typeof kind === "string" && kind.length > 0, `parkPlan records the park as kind ${JSON.stringify(kind)}, and the declined-park lines and the relabel read that kind back to decide what a strand is`);
  const tip = rev(root, STAGING_BRANCH);
  const why = planRefusal({ root, ticket, startTip, tip });
  if (why) return { why };
  return { rec: { ticket, tickets: strandTickets(root, startTip).tickets, kind, startTip: startTip ?? null, parkedTip: tip, expectedTip: tip, detail: String(detail).slice(-2000) } };
}

export function parkStrand({ root, ticket, kind, startTip = null, detail = "", between = () => {} }) {
  assert(typeof between === "function", `parkStrand calls between (${typeof between}) once the parked ref exists and before staging moves, and a non-function would abandon the park halfway with the journal already written`);
  const { rec, why } = parkPlan({ root, ticket, kind, startTip, detail });
  if (!rec) return { parked: false, why };
  writeJournal(root, rec);
  const rollBack = (why) => ({ parked: false, why, undone: reconcileParking(root) });
  if (git(root, ["update-ref", `refs/heads/${parkedRef(ticket)}`, rec.parkedTip, ABSENT]) === null) return rollBack("the parked ref could not be created");
  between();
  try {
    moveStaging(root, rec);
  } catch (e) {
    return rollBack(String(e?.message ?? e));
  }
  clearJournal(root);
  return { parked: true, ...rec, ref: parkedRef(ticket) };
}

export function reconcileParking(root) {
  const rec = readJournal(root);
  if (!rec) return null;
  assert(Number.isInteger(rec.ticket) && rec.ticket > 0, `reconcileParking finishes the park of ticket ${JSON.stringify(rec.ticket)}, and the ref it inspects and deletes is built from that number — a record without one would reconcile against afk/parked/undefined`);
  assert(typeof rec.parkedTip === "string" && rec.parkedTip.length > 0, `reconcileParking compares the live ref against the ${JSON.stringify(rec.parkedTip)} this park recorded, and a record with no tip compares against nothing and silently rolls a good park back`);
  const ref = parkedRef(rec.ticket);
  const parkedAt = rev(root, ref);
  const staging = rev(root, STAGING_BRANCH);
  let outcome = "rolled-back";
  if (parkedAt === rec.parkedTip && staging === rec.expectedTip) {
    moveStaging(root, rec);
    outcome = "completed";
  } else if (parkedAt === rec.parkedTip && staging === rec.startTip) {
    outcome = "completed";
  } else if (parkedAt === rec.parkedTip) {
    git(root, ["update-ref", "-d", `refs/heads/${ref}`, parkedAt]);
  }
  clearJournal(root);
  return { outcome, ...rec, ref };
}

const lockDirOf = (root) => join(root, ".sandcastle", "afk.lock");
const runInFlight = (root) => Boolean(readHolder(lockDirOf(root))) && lockAgeMs(lockDirOf(root)) < STALE_MS_DEFAULT;
const MID_RUN = "an AFK run holds the single-flight lock — a parked landing is end-of-run or human-only, never mid-run; nothing moved";

export async function landParked({ root, ticket, syncArgs = {} }) {
  assert(typeof root === "string" && root.length > 0, `landParked lands the parked ref in ${JSON.stringify(root)}, and an empty root would sync and delete a ref in whichever tree the process happens to sit in`);
  const ref = parkedRef(ticket);
  if (!rev(root, ref)) return { outcome: "absent", ref };
  if (!syncArgs.endOfRun && runInFlight(root)) return { outcome: "refused", kind: "preflight", ref, deleted: false, commits: 0, detail: MID_RUN };
  return { ...(await endOfRunSync({ ...syncArgs, repoRoot: root, branch: ref, deleteOnSuccess: true })), ref };
}
