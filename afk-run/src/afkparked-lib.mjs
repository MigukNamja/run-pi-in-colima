import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { STALE_MS_DEFAULT, lockAgeMs, readHolder } from "./afklock.mjs";
import { STAGING_BRANCH, endOfRunSync } from "./afksync.mjs";

export const PARKED_PREFIX = "afk/parked/";
const JOURNAL_NAME = "afk.parked.json";
export const parkedRef = (ticket) => {
  assert(Number.isInteger(ticket), `parkedRef names the ref afk/parked/${JSON.stringify(ticket)} after the ticket that owns the strand, and a ticket that is not a whole number names a ref no parked branch, journal record or relabel will ever match`);
  assert(ticket > 0, `parkedRef names afk/parked/${JSON.stringify(ticket)}, and a ticket that is not positive is not an issue number the retry note, the landing or the merge-blocked bug can point at`);
  return `${PARKED_PREFIX}${ticket}`;
};
const PARKABLE_KINDS = new Set(["untraceable", "capability"]);
const BUDGET_PARKABLE_KINDS = new Set(["suite", "shape", "coverage"]);
export const REPAIR_BUDGET = 2;
export const MAX_CONSECUTIVE_PARKS = 3;
const ABSENT = "0".repeat(40);
export const PARKED_REF_EXISTS = "a parked ref for this ticket already exists";

export const repairSessionsLeft = (used) => {
  assert(used === null || used === undefined || Number.isInteger(used), `repairSessionsLeft weighs ${JSON.stringify(used)} repair sessions bought so far against a budget of ${REPAIR_BUDGET}, and a count that is not a whole number buys a session the budget has no room for`);
  assert(used === null || used === undefined || used >= 0, `repairSessionsLeft is asked whether ${JSON.stringify(used)} repair sessions are left, and a negative count is one the night never wrote`);
  return (used ?? 0) < REPAIR_BUDGET;
};

export const parkCandidateKind = (kind) => {
  assert(kind === null || kind === undefined || typeof kind === "string", `parkCandidateKind sorts the refusal kind ${JSON.stringify(kind)} into the kinds a spent budget parks, and a kind that is not text parks a strand for a refusal no report can name`);
  const always = PARKABLE_KINDS.has(kind);
  const withBudget = BUDGET_PARKABLE_KINDS.has(kind);
  assert(always === false || withBudget === false, `parkCandidateKind counted ${JSON.stringify(kind)} as a kind that parks with or without the budget spent, and a kind in both tables would park a strand on a budget the night has not earned`);
  return always || withBudget;
};

export const parkable = ({ verdict, kind, budgetSpent = false }) => {
  assert(verdict === null || verdict === undefined || typeof verdict === "string", `parkable weighs the blame verdict ${JSON.stringify(verdict)} before it moves anything, and only the session's own strand is the session's to park`);
  assert(kind === null || kind === undefined || typeof kind === "string", `parkable parks on the refusal kind ${JSON.stringify(kind)}, and a kind that is not text strands work the queue was told to park`);
  return verdict === "own" && (PARKABLE_KINDS.has(kind) || (budgetSpent && BUDGET_PARKABLE_KINDS.has(kind)));
};

function git(root, args) {
  assert(typeof root === "string" && root.length > 0, `git asks ${JSON.stringify(root)} for the refs and the log a park reads and moves, and an empty root runs it in the process's own working directory`);
  assert(Array.isArray(args) && args.length > 0, `git ran ${JSON.stringify(args)} against the repository, and an argument list that is not a non-empty list of argv words is not a git command`);
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

const rev = (root, ref) => {
  assert(typeof root === "string" && root.length > 0, `rev verifies refs/heads/${JSON.stringify(ref)} inside ${JSON.stringify(root)}, and an empty root verifies it in whichever tree the process happens to sit in`);
  assert(typeof ref === "string" && ref.length > 0, `rev verifies the branch ${JSON.stringify(ref)}, and an empty name verifies the repository's HEAD, which answers a sha for a branch that does not exist`);
  return git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${ref}`]);
};
const isAncestor = (root, a, b) => {
  assert(typeof a === "string" && a.length > 0, `isAncestor asks whether ${JSON.stringify(a)} is behind ${JSON.stringify(b)}, and an empty first sha compares nothing against the tip`);
  assert(typeof b === "string" && b.length > 0, `isAncestor asks whether ${JSON.stringify(a)} is behind ${JSON.stringify(b)}, and an empty second sha reads every strand as already landed`);
  return git(root, ["merge-base", "--is-ancestor", a, b]) !== null;
};
const journalPath = (root) => {
  assert(typeof root === "string" && root.length > 0, `journalPath puts the park journal under ${JSON.stringify(root)}, and an empty root resolves it against the process's working directory — the journal would describe a park in a tree that is not the one being parked`);
  const path = join(resolve(root), ".sandcastle", JOURNAL_NAME);
  assert(path.endsWith(join(".sandcastle", JOURNAL_NAME)), `journalPath put the park record at ${JSON.stringify(path)}, and a journal outside the tree's own .sandcastle directory survives a clean checkout and is reconciled from a park that no longer exists`);
  return path;
};

function readJournal(root) {
  assert(typeof root === "string" && root.length > 0, `readJournal reads the half-finished park out of ${JSON.stringify(root)}, and an empty root reads the journal of whichever tree the process happens to sit in`);
  let rec = null;
  try {
    rec = JSON.parse(readFileSync(journalPath(root), "utf8"));
  } catch {
    return null;
  }
  assert(rec === null || typeof rec === "object", `readJournal parsed ${JSON.stringify(rec)} out of the park journal, and a record that is not one has no ticket or tip for reconcileParking to finish`);
  return rec;
}

function writeJournal(root, rec) {
  assert(rec !== null && typeof rec === "object", `writeJournal stores ${JSON.stringify(rec)} as the record a crashed park is reconciled from, and a non-object leaves a record with no ticket or tip to reconcile`);
  assert(typeof root === "string" && root.length > 0, `writeJournal puts the park journal under ${JSON.stringify(root)}, and an empty root resolves it against the process's working directory — the journal would describe a park in a tree that is not the one being parked`);
  const path = journalPath(root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

const clearJournal = (root) => {
  assert(typeof root === "string" && root.length > 0, `clearJournal deletes the park record under ${JSON.stringify(root)}, and an empty root deletes the journal of whichever tree the process happens to sit in`);
  const path = journalPath(root);
  assert(path.endsWith(JOURNAL_NAME), `clearJournal deleted ${JSON.stringify(path)}, and anything that is not the park journal is a file of the tree's own taken with it`);
  rmSync(path, { force: true });
};

function moveStaging(root, { startTip, expectedTip }) {
  assert(typeof expectedTip === "string" && expectedTip.length > 0, `moveStaging moves afk/staging only if it is still at ${JSON.stringify(expectedTip)}, and that old value is the whole safety of the move — without it a concurrent move would be overwritten instead of refused`);
  assert(startTip === null || startTip === undefined || typeof startTip === "string", `moveStaging treats an absent start tip (${JSON.stringify(startTip)}) as "delete the branch", and anything else would be handed to update-ref as a commit to move to`);
  const ref = `refs/heads/${STAGING_BRANCH}`;
  if (git(root, startTip ? ["update-ref", ref, startTip, expectedTip] : ["update-ref", "-d", ref, expectedTip]) === null) {
    throw new Error(`${STAGING_BRANCH} no longer at ${expectedTip.slice(0, 7)} — a concurrent move refused the park`);
  }
}

export function parkedBranches(root) {
  assert(typeof root === "string" && root.length > 0, `parkedBranches lists the parked refs inside ${JSON.stringify(root)}, and an empty root lists the branches of whichever tree the process happens to sit in`);
  const out = git(root, ["for-each-ref", "--format=%(refname:short) %(objectname)", `refs/heads/${PARKED_PREFIX}`]) ?? "";
  const baskets = out
    .split("\n")
    .map((line) => line.match(/^afk\/parked\/(\d+) ([0-9a-f]{40})$/))
    .filter(Boolean)
    .map((m) => ({ ticket: Number(m[1]), ref: `${PARKED_PREFIX}${m[1]}`, tip: m[2], tickets: parkedStrandTickets(root, "HEAD", m[2]).tickets }));
  assert(baskets.every((b) => Number.isInteger(b.ticket) && b.ticket > 0), `parkedBranches reported ${JSON.stringify(baskets.map((b) => b.ticket))} as the parked tickets, and a basket whose ticket is not an issue number can be neither landed nor relabelled`);
  return baskets;
}

export function parkedStrandTickets(root, base = "HEAD", tip = STAGING_BRANCH) {
  assert(typeof root === "string" && root.length > 0, `parkedStrandTickets reads the strand's commits out of ${JSON.stringify(root)}, and an empty root reads the log of whichever tree the process happens to sit in`);
  assert(typeof tip === "string" && tip.length > 0, `parkedStrandTickets logs the range ending at ${JSON.stringify(tip)}, and an empty end reads the whole history as one strand`);
  const out = git(root, ["log", "--reverse", "--format=%s", `${base ?? "HEAD"}..${tip}`]) ?? "";
  const subjects = out.split("\n").filter(Boolean);
  const numbers = subjects.map((line) => line.match(/^#(\d+):/)?.[1]).map((n) => (n === undefined ? null : Number(n)));
  const found = { tickets: [...new Set(numbers.filter((n) => n !== null))], allPrefixed: subjects.length > 0 && numbers.every((n) => n !== null) };
  assert(found.tickets.every((n) => Number.isInteger(n) && n > 0), `parkedStrandTickets found ${JSON.stringify(found.tickets)} as the tickets the strand carries, and the pick, the relabel and the merge-blocked bug all act on those numbers`);
  return found;
}

export const unlandedParked = (root) => {
  assert(typeof root === "string" && root.length > 0, `unlandedParked reads the parked baskets inside ${JSON.stringify(root)}, and an empty root reads whichever tree the process happens to sit in`);
  const baskets = parkedBranches(root).filter((p) => !isAncestor(root, p.tip, "HEAD"));
  assert(baskets.every((p) => p.ref.startsWith(PARKED_PREFIX)), `unlandedParked reported ${JSON.stringify(baskets.map((p) => p.ref))} as parked and unlanded, and a basket outside the parked prefix would be landed as a branch the queue never parked`);
  return baskets;
};

const stagingCheckedOut = (root) => {
  assert(typeof root === "string" && root.length > 0, `stagingCheckedOut asks whether ${JSON.stringify(root)} has ${STAGING_BRANCH} checked out in a worktree, and an empty root asks about the process's own tree`);
  const listed = git(root, ["worktree", "list", "--porcelain"]);
  assert(typeof listed === "string", `stagingCheckedOut read ${JSON.stringify(listed)} as the worktree list, and a listing git refused reads as no worktree at all — a park would then move a branch that is checked out`);
  return listed.split("\n").includes(`branch refs/heads/${STAGING_BRANCH}`);
};

function tipRefusal({ root, ticket, startTip, tip }) {
  assert(typeof root === "string", `tipRefusal asks git in ${JSON.stringify(root)} whether the strand is still there, and a root that is not a path asks git in the process's own working directory`);
  assert(startTip === null || typeof startTip === "string", `tipRefusal compares the strand's start tip ${JSON.stringify(startTip)} against the tip it would park, and a start that is not a sha reads as a strand whose base is not behind it`);
  if (!Number.isInteger(ticket) || ticket <= 0) return "no ticket owns the strand";
  if (!tip || isAncestor(root, tip, "HEAD")) return "nothing is stranded";
  if (startTip && (startTip === tip || !isAncestor(root, startTip, tip))) return "the start tip is not behind the tip";
  return null;
}

function stateRefusal({ root, ticket }) {
  assert(Number.isInteger(ticket) && ticket > 0, `stateRefusal looks for an already parked afk/parked/${JSON.stringify(ticket)}, and a ticket that is not an issue number finds no ref for a park that does exist`);
  assert(typeof root === "string" && root.length > 0, `stateRefusal reads the worktree list and the park journal of ${JSON.stringify(root)}, and an empty root reads whichever tree the process happens to sit in`);
  if (stagingCheckedOut(root)) return `${STAGING_BRANCH} is checked out in a worktree`;
  if (rev(root, parkedRef(ticket))) return PARKED_REF_EXISTS;
  if (readJournal(root)) return "a parking for this ticket is already recorded";
  return null;
}

const planRefusal = (args) => {
  assert(args === null || typeof args === "object", `planRefusal reads the tree, the ticket and both tips out of ${JSON.stringify(args)}, and a plan request that is not a record plans a park against no tip at all`);
  const why = tipRefusal(args) ?? stateRefusal(args);
  assert(why === null || why === undefined || typeof why === "string", `planRefusal refused the park with ${JSON.stringify(why)}, and a refusal that is not text stops the night under a reason no operator can match to a refusal`);
  return why;
};

function parkPlan({ root, ticket, kind, startTip, detail }) {
  assert(typeof root === "string" && root.length > 0, `parkPlan reads the stranded tip out of ${JSON.stringify(root)}, and an empty root plans the park against whatever tree the process sits in`);
  assert(typeof kind === "string" && kind.length > 0, `parkPlan records the park as kind ${JSON.stringify(kind)}, and the declined-park lines and the relabel read that kind back to decide what a strand is`);
  const tip = rev(root, STAGING_BRANCH);
  const why = planRefusal({ root, ticket, startTip, tip });
  if (why) return { why };
  return { rec: { ticket, tickets: parkedStrandTickets(root, startTip).tickets, kind, startTip: startTip ?? null, parkedTip: tip, expectedTip: tip, detail: String(detail).slice(-2000) } };
}

export function parkStrand({ root, ticket, kind, startTip = null, detail = "", between = () => {} }) {
  assert(typeof between === "function", `parkStrand calls between (${typeof between}) once the parked ref exists and before staging moves, and a non-function would abandon the park halfway with the journal already written`);
  assert(startTip === null || typeof startTip === "string", `parkStrand parks the commits after the start tip ${JSON.stringify(startTip)}, and a start that is not a sha is handed to update-ref as the commit staging should move to`);
  const { rec, why } = parkPlan({ root, ticket, kind, startTip, detail });
  if (!rec) return { parked: false, why };
  writeJournal(root, rec);
  const rollBack = (why) => {
    assert(typeof why === "string", `rollBack undoes a park and tells the operator it was refused because ${JSON.stringify(why)}, and a refusal that is not text says the strand was put back for no reason at all`);
    const undone = reconcileParking(root);
    assert(undone === null || undone.outcome === "rolled-back" || undone.outcome === "completed", `rollBack found the journal it is undoing at ${JSON.stringify(undone?.outcome)}, and an outcome outside those two leaves the operator without a word on whether the strand moved`);
    return { parked: false, why, undone };
  };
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
  const atRecordedTip = parkedAt === rec.parkedTip;
  const staging = rev(root, STAGING_BRANCH);
  let outcome = "rolled-back";
  if (atRecordedTip && staging === rec.expectedTip) {
    moveStaging(root, rec);
    outcome = "completed";
  } else if (atRecordedTip && staging === rec.startTip) {
    outcome = "completed";
  } else if (atRecordedTip) {
    git(root, ["update-ref", "-d", `refs/heads/${ref}`, parkedAt]);
  }
  clearJournal(root);
  return { outcome, ...rec, ref };
}

const lockDirOf = (root) => {
  assert(typeof root === "string" && root.length > 0, `lockDirOf puts the single-flight lock under ${JSON.stringify(root)}, and an empty root locks whichever tree the process happens to sit in`);
  const path = join(resolve(root), ".sandcastle", "afk.lock");
  assert(path.endsWith(join(".sandcastle", "afk.lock")), `lockDirOf locked ${JSON.stringify(path)}, and a lock outside the tree's own .sandcastle directory lets a second run start beside a live one`);
  return path;
};
const runInFlight = (root) => {
  assert(typeof root === "string" && root.length > 0, `runInFlight asks whether ${JSON.stringify(root)} holds the single-flight lock, and an empty root asks about whichever tree the process happens to sit in`);
  const dir = lockDirOf(root);
  const holder = readHolder(dir);
  const age = lockAgeMs(dir);
  assert(holder === null || Number.isFinite(age), `runInFlight weighed the holder it read against an age of ${JSON.stringify(age)} ms under the ${STALE_MS_DEFAULT} ms stale window, and an age that is not a number holds the landings behind a run that died`);
  return Boolean(holder) && age < STALE_MS_DEFAULT;
};
const MID_RUN = "an AFK run holds the single-flight lock — a parked landing is end-of-run or human-only, never mid-run; nothing moved";

export async function landParked({ root, ticket, syncArgs = {} }) {
  assert(typeof root === "string" && root.length > 0, `landParked lands the parked ref in ${JSON.stringify(root)}, and an empty root would sync and delete a ref in whichever tree the process happens to sit in`);
  assert(syncArgs === null || syncArgs === undefined || typeof syncArgs === "object", `landParked hands ${JSON.stringify(syncArgs)} to the end-of-run sync, and a sync argument that is not a record syncs with no gate at all`);
  const ref = parkedRef(ticket);
  if (!rev(root, ref)) return { outcome: "absent", ref };
  if (!syncArgs.endOfRun && runInFlight(root)) return { outcome: "refused", kind: "preflight", ref, deleted: false, commits: 0, detail: MID_RUN };
  return { ...(await endOfRunSync({ ...syncArgs, repoRoot: root, branch: ref, deleteOnSuccess: true })), ref };
}
