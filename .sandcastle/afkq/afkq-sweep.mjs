import { strict as assert } from "node:assert";
import { STAGING_BRANCH } from "../afksync.mjs";
import { gitOut, gitStatus, stagingAhead } from "../afkgit.mjs";
import { findOpenMergeBlockedBugs, isAgentActionable, mergeBlockedFailures, mergeBlockedRefs, mergeBlockedTips } from "../afkbugbody.mjs";
import { ghIssueState } from "./afkq-gh.mjs";

export async function sweepBugsQuietly({ gh, root, errOut, phase, retryNote }) {
  assert(typeof phase === "string" && phase.length > 0, `the ${JSON.stringify(phase)} merge-blocked sweep names its phase in the line the operator reads, and a blank one leaves them unable to tell the startup sweep from the exit one`);
  assert(typeof root === "string" && root.length > 0, `the ${phase} merge-blocked sweep decides which bugs have landed by reading the staging branch's commits under ${JSON.stringify(root)}, and a blank repo path would leave every open bug looking still stranded`);
  assert(typeof gh === "function" && typeof errOut?.write === "function", `the ${phase} merge-blocked sweep files or updates through the gh runner it was handed (${typeof gh}) and reports a sweep that failed to errOut (${typeof errOut?.write}), so the human knows it retries`);
  try {
    await sweepMergeBlockedBugs({ gh, root, errOut });
  } catch (e) {
    errOut.write(`AFK queue: the ${phase} merge-blocked sweep failed (${e?.message ?? e}) — it retries ${retryNote}.\n`);
  }
}

export const UNOBSERVED = Symbol("unobserved");

export const CLOSE_ERROR = Symbol("close-error");

export function stagingCommitsAfterSession(root) {
  assert(typeof root === "string" && root.length > 0, `the staging commit count needs a repo path, got ${typeof root} "${root}"`);
  const tip = stagingTip(root);
  if (!tip) return null;
  const count = gitOut(["rev-list", "--count", `HEAD..${STAGING_BRANCH}`], root);
  assert(count === null || typeof count === "string", `the staging rev-list answered ${typeof count}; gitOut gives a string or null`);
  return count ?? UNOBSERVED;
}

export function stagingTip(root) {
  assert(typeof root === "string" && root.length > 0, `the staging tip read needs a repo path, got ${typeof root} "${root}"`);
  const tip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  assert(tip === null || typeof tip === "string", `the staging rev-parse answered ${typeof tip}; gitOut gives a string or null`);
  return tip;
}

export const REPAIR_RUNBOOK = [
  "Two consecutive repair attempts have failed on this strand — relabeled ready-for-human per the #267 budget; it must not sit silently ready-for-agent forever. Self-contained runbook:",
  "",
  "Preconditions: a clone of this repo, git and an authenticated gh available.",
  "1. `bash bin/lib/afksync.sh --preflight` — expected: exit 0; a refusal names the repair (do exactly that).",
  "2. `git log --oneline main..afk/staging` (the stranded work) vs `git log --oneline afk/staging..main` (main's side).",
  "3. On `afk/staging`: `git merge main` (resolve conflicts) OR `git rebase main` — then `npm test` must be green.",
  "4. On `main`: `git merge --ff-only afk/staging` — expected: a fast-forward; then `git branch -d afk/staging`.",
  "5. Close this bug with the landing sha. Paste any failure output back here.",
  "",
  "Never: reset/stash the host tree, `--no-verify`, force-push, rewriting main's landed history.",
].join("\n");

export function tipIsAncestor(tip, root) {
  assert(typeof tip === "string" && tip.length > 0, `the ancestry check needs a commit sha, got ${typeof tip} "${tip}"`);
  assert(typeof root === "string" && root.length > 0, `the ancestry check needs a repo path, got ${typeof root} "${root}"`);
  return gitStatus(["merge-base", "--is-ancestor", tip, "HEAD"], root) === 0;
}

export function stagingVanished(st) {
  assert(st !== null && typeof st === "object", `the vanished check needs the staging state, got ${st}`);
  assert(typeof st.exists === "boolean" && typeof st.count === "number", `the vanished check needs a boolean exists and a number count, got ${typeof st.exists} "${st.exists}" and ${typeof st.count} "${st.count}"`);
  return !st.exists || st.count === 0;
}

export function allRefsClosed(states) {
  assert(Array.isArray(states), `the closure check needs the ref states array, got ${typeof states}`);
  assert(states.every((st) => typeof st === "string"), `the closure check needs one gh issue-state string per recorded ref, got one that is a ${typeof states.find((st) => typeof st !== "string")} — resolve that ref's gh read; until it resolves the bug stays open and the next sweep retries it`);
  return states.length > 0 && states.every((st) => st === "CLOSED");
}

function landedTip(tips, facts) {
  assert(Array.isArray(tips), `the tip scan needs the recorded tips array, got ${typeof tips}`);
  assert(typeof facts.ancestor === "function", `the tip scan needs the sweep's git facts, ancestor is ${typeof facts.ancestor}`);
  return tips.find((tip) => facts.ancestor(tip)) ?? null;
}

export async function closeMergedTipBug({ gh, bug, tips, facts, errOut }) {
  const tip = landedTip(tips, facts);
  assert(tip === null || typeof tip === "string", `the tip scan answered ${typeof tip}; a recorded tip is a sha string or nothing`);
  assert(typeof gh === "function" && typeof errOut.write === "function", `the tip close needs a gh (${typeof gh}) and an errOut writer (${typeof errOut.write})`);
  if (tip === null) return null;
  try {
    await gh(["issue", "close", String(bug.number), "--comment",
      `Landed on main in ${facts.landing()}: recorded stranded tip ${tip.slice(0, 7)} is now an ancestor of the host branch — the merge-blocked bug closes (the launcher's sweep, #267). ` +
        `Staging cleanup is the boundary's own (\`git branch -d\` after a landing; stale-but-merged tips are cleaned at the next startup).`]);
    return bug.number;
  } catch (e) {
    errOut.write(`AFK queue: closing the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it stays open and retries at the next startup/pre-pick.\n`);
    return CLOSE_ERROR;
  }
}

export async function closeDrainedRefsBug({ gh, bug, refs, facts, errOut }) {
  assert(Array.isArray(refs), `the drained check needs the recorded refs array, got ${typeof refs}`);
  assert(typeof gh === "function" && typeof errOut.write === "function", `the refs close needs a gh (${typeof gh}) and an errOut writer (${typeof errOut.write})`);
  if (refs.length === 0) return null;
  const st = facts.staging();
  if (!stagingVanished(st)) return null;
  const states = await Promise.all(refs.map((n) => ghIssueState(gh, n)));
  if (!allRefsClosed(states)) return null;
  try {
    await gh(["issue", "close", String(bug.number), "--comment", `Staging is ${st.exists ? "empty" : "gone"} and every recorded ticket ref (${refs.map((n) => `#${n}`).join(", ")}) is closed — the rebase repair cell: rewritten tips are never ancestors, the work landed patch-equivalent. Landed on main in ${facts.landing()}. The merge-blocked bug closes (the launcher's sweep, #267).`]);
    return bug.number;
  } catch (e) {
    errOut.write(`AFK queue: closing the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it stays open and retries at the next startup/pre-pick.\n`);
    return CLOSE_ERROR;
  }
  return null;
}

export function sweepGitFacts(root) {
  assert(typeof root === "string" && root.length > 0, `the sweep's git facts need a repo path, got ${typeof root} "${root}"`);
  let landingSha = null;
  let stagingState = null;
  const ancestors = new Map();
  const facts = {
    landing: () => {
      if (landingSha === null) landingSha = (gitOut(["rev-parse", "--short", "HEAD"], root) ?? "HEAD").slice(0, 7);
      return landingSha;
    },
    staging: () => {
      if (stagingState === null) stagingState = stagingAhead(root);
      return stagingState;
    },
    ancestor: (tip) => {
      if (!ancestors.has(tip)) ancestors.set(tip, tipIsAncestor(tip, root));
      return ancestors.get(tip);
    },
  };
  assert(typeof facts.landing === "function" && typeof facts.ancestor === "function", `the sweep's git facts must answer landing (${typeof facts.landing}) and ancestor (${typeof facts.ancestor}), the two the close paths call`);
  return facts;
}

export async function sweepOneMergeBlockedBug(gh, bug, facts, errOut) {
  assert(typeof gh === "function", `the per-bug sweep needs a gh, got ${typeof gh}`);
  const tips = mergeBlockedTips(bug.body);
  const refs = mergeBlockedRefs(bug.body);
  assert(Array.isArray(tips) && Array.isArray(refs), `the bug body parses to tips (${typeof tips}) and refs (${typeof refs})`);
  const merged = await closeMergedTipBug({ gh, bug, tips, facts, errOut });
  if (merged != null) return merged;
  return closeDrainedRefsBug({ gh, bug, refs, facts, errOut });
}

export async function escalateMergeBlockedBug(gh, bug, errOut) {
  assert(typeof gh === "function", `the escalation needs a gh, got ${typeof gh}`);
  assert(typeof errOut.write === "function", `the escalation needs an errOut writer, got ${typeof errOut.write}`);
  if (mergeBlockedFailures(bug.body) < 2 || !isAgentActionable(bug)) return;
  let relabeled = false;
  try {
    await gh(["issue", "edit", String(bug.number), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
    relabeled = true;
    await gh(["issue", "comment", String(bug.number), "--body", REPAIR_RUNBOOK]);
    errOut.write(`AFK queue: two consecutive failed repair attempts on the merge-blocked bug (#${bug.number}) — relabeled ready-for-human with a self-contained runbook.\n`);
  } catch (e) {
    const left = relabeled
      ? `the relabel landed and the runbook comment did not, so #${bug.number} is ready-for-human with no runbook — the relabel is the once-per-bug guard and the next sweep will not repost it, so paste the runbook this escalation would have posted onto the bug by hand`
      : "neither label nor runbook landed, so it retries at the next sweep";
    errOut.write(`AFK queue: escalating the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; ${left}.\n`);
  }
}

export async function sweepMergeBlockedBugs({ gh, root, errOut }) {
  assert(typeof root === "string" && root.length > 0, `the merge-blocked sweep needs a repo path, got ${typeof root} "${root}"`);
  assert(typeof gh === "function", `the merge-blocked sweep needs a gh, got ${typeof gh}`);
  let bugs = [];
  try {
    bugs = await findOpenMergeBlockedBugs(gh);
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked sweep could not query the tracker (${e?.message ?? e}) — it retries pre-pick and at the next startup.\n`);
    return [];
  }
  const facts = sweepGitFacts(root);
  const closed = [];
  for (const bug of bugs) {
    const n = await sweepOneMergeBlockedBug(gh, bug, facts, errOut);
    if (n === CLOSE_ERROR) continue;
    if (n != null) {
      closed.push(n);
      errOut.write(`AFK queue: merge-blocked bug #${n} closed — its strand has landed.\n`);
      continue;
    }
    await escalateMergeBlockedBug(gh, bug, errOut);
  }
  return closed;
}
