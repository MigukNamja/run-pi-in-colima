import { STAGING_BRANCH } from "../afksync.mjs";
import { gitOut, gitStatus, stagingAhead } from "../afkgit.mjs";
import { findOpenMergeBlockedBugs, isAgentActionable, mergeBlockedFailures, mergeBlockedRefs, mergeBlockedTips } from "../afkbugbody.mjs";
import { ghIssueState } from "./afkq-gh.mjs";

export const UNOBSERVED = Symbol("unobserved");

export const CLOSE_ERROR = Symbol("close-error");

export function stagingCommitsAfterSession(root) {
  if (!stagingTip(root)) return null;
  return gitOut(["rev-list", "--count", `HEAD..${STAGING_BRANCH}`], root) ?? UNOBSERVED;
}

export function stagingTip(root) {
  return gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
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
  return gitStatus(["merge-base", "--is-ancestor", tip, "HEAD"], root) === 0;
}

export function stagingVanished(st) {
  return !st.exists || st.count === 0;
}

export function allRefsClosed(states) {
  return states.length > 0 && states.every((s) => s === "CLOSED");
}

export async function closeMergedTipBug({ gh, bug, tips, facts, errOut }) {
  for (const tip of tips) {
    if (!facts.ancestor(tip)) continue;
    const landing = facts.landing();
    const comment =
      `Landed on main in ${landing}: recorded stranded tip ${tip.slice(0, 7)} is now an ancestor of the host branch — the merge-blocked bug closes (the launcher's sweep, #267). ` +
      `Staging cleanup is the boundary's own (\`git branch -d\` after a landing; stale-but-merged tips are cleaned at the next startup).`;
    try {
      await gh(["issue", "close", String(bug.number), "--comment", comment]);
      return bug.number;
    } catch (e) {
      errOut.write(`AFK queue: closing the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it stays open and retries at the next startup/pre-pick.\n`);
      return CLOSE_ERROR;
    }
    return null;
  }
  return null;
}

export async function closeDrainedRefsBug({ gh, bug, refs, facts, errOut }) {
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
  let landingSha = null;
  let stagingState = null;
  const ancestors = new Map();
  return {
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
}

export async function sweepOneMergeBlockedBug(gh, bug, facts, errOut) {
  const tips = mergeBlockedTips(bug.body);
  const refs = mergeBlockedRefs(bug.body);
  const merged = await closeMergedTipBug({ gh, bug, tips, facts, errOut });
  if (merged != null) return merged;
  return closeDrainedRefsBug({ gh, bug, refs, facts, errOut });
}

export async function escalateMergeBlockedBug(gh, bug, errOut) {
  if (mergeBlockedFailures(bug.body) < 2 || !isAgentActionable(bug)) return;
  try {
    await gh(["issue", "edit", String(bug.number), "--add-label", "ready-for-human", "--remove-label", "ready-for-agent"]);
    await gh(["issue", "comment", String(bug.number), "--body", REPAIR_RUNBOOK]);
    errOut.write(`AFK queue: two consecutive failed repair attempts on the merge-blocked bug (#${bug.number}) — relabeled ready-for-human with a self-contained runbook.\n`);
  } catch (e) {
    errOut.write(`AFK queue: escalating the merge-blocked bug #${bug.number} failed — ${e?.message ?? e}; it retries at the next sweep.\n`);
  }
}

export async function sweepMergeBlockedBugs({ gh, root, errOut }) {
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
