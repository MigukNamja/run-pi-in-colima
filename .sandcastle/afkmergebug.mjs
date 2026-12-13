import assert from "node:assert/strict";
import { gitOut, orderedIssueNumbers, revListWithSubjects, stagingAhead } from "./afkgit.mjs";
import { bugForStrand, findOpenMergeBlockedBugs, MERGE_BLOCKED_TITLE, mergeBlockedBody, mergeBlockedComment, mergeBlockedFailures, mergeBlockedTips } from "./afkbugbody.mjs";
import { mergeBlockedLabel, STAGING_BRANCH } from "./afksync.mjs";

async function updateMergeBlockedBug({ gh, bug, st, kind, refs, detail, rejected, watchdog, repairFailures, parked = null }) {
  assert(typeof st?.tip === "string" && st.tip.length > 0, `updateMergeBlockedBug appends an update for the stranded tip ${JSON.stringify(st?.tip)}, and the bug body keys the strand on that sha — an empty one appends an update to no commit`);
  assert(Number.isInteger(repairFailures), `updateMergeBlockedBug carries ${repairFailures} repair failures into the body, and it adds them to the failures the body already recorded — a non-number writes NaN into the running count`);
  const prevFailures = mergeBlockedFailures(bug.body);
  const failures = prevFailures + repairFailures;
  const haveTip = mergeBlockedTips(bug.body).includes(st.tip);
  await gh(["issue", "comment", String(bug.number), "--body", mergeBlockedComment({ tip: st.tip, count: st.count, kind, status: "updated" })]);
  if (!haveTip || failures !== prevFailures) {
    const section = mergeBlockedBody({ tip: st.tip, count: st.count, kind, refs, detail, rejected, watchdog, repairFailures: failures, update: true, parked });
    await gh(["issue", "edit", String(bug.number), "--body", `${bug.body.trimEnd()}\n\n${section}\n`]);
  }
  return { status: "updated", number: bug.number };
}

async function fileMergeBlockedBug({ gh, st, kind, refs, detail, rejected, watchdog, repairFailures, errOut, parked = null }) {
  assert(typeof st?.tip === "string" && st.tip.length > 0, `fileMergeBlockedBug files a merge-blocked bug against the stranded tip ${JSON.stringify(st?.tip)}, and the operator line shortens that sha — a blank one files a bug about no commit`);
  assert(typeof errOut?.write === "function", `fileMergeBlockedBug reports the filed bug to ${typeof errOut?.write}, and that line is the only record the night leaves that commits are stranded`);
  const raw = await gh(["issue", "create", "--title", `${MERGE_BLOCKED_TITLE} — ${kind}`, "--body", mergeBlockedBody({ tip: st.tip, count: st.count, kind, refs, detail, rejected, watchdog, repairFailures, update: true, parked }), "--label", mergeBlockedLabel(kind)]);
  const number = Number(String(raw).match(/issues\/(\d+)/)?.[1]);
  errOut.write(`AFK queue: stranded commits on ${parked ? parked.ref : STAGING_BRANCH} (tip ${st.tip.slice(0, 7)}, ${st.count} commit${st.count === 1 ? "" : "s"}) — merge-blocked bug ${Number.isFinite(number) ? `#${number} filed` : "created"} (label ${mergeBlockedLabel(kind)}).\n`);
  return { status: "filed", number: Number.isFinite(number) ? number : null };
}

function strandAhead(root, parked) {
  assert(root === null || root === undefined || typeof root === "string", `strandAhead counts the strand's commits with git in ${JSON.stringify(root)}, and a root that is not the repository answers no count, so no merge-blocked bug is filed for commits that are stranded`);
  const st = parked
    ? { exists: true, tip: parked.parkedTip, count: Number(gitOut(["rev-list", "--count", `HEAD..${parked.parkedTip}`], root)) || 0 }
    : stagingAhead(root);
  assert(Number.isInteger(st.count) && st.count >= 0, `strandAhead reports the strand as ${JSON.stringify(st.count)} commits ahead of HEAD, and a count that is not a whole number of commits files a bug whose first line an operator cannot act on`);
  return st;
}

export async function fileOrUpdateMergeBlockedBug({ gh, root, kind, detail, rejected, watchdog = null, repairFailures, errOut, parked = null }) {
  assert(Number.isInteger(repairFailures), `fileOrUpdateMergeBlockedBug records ${repairFailures} repair failures on the merge-blocked bug, and both filing paths put that count in the body a human reads to decide whether to keep repairing`);
  assert(typeof errOut?.write === "function", `fileOrUpdateMergeBlockedBug reports a filing that could not complete to ${typeof errOut?.write}, and both catch handlers return a blocked status only after saying so`);
  const st = strandAhead(root, parked);
  if (!st.exists || st.count === 0) return null;
  let bugs = [];
  try {
    bugs = await findOpenMergeBlockedBugs(gh);
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked bug could not be filed — gh failed (${e?.message ?? e}); the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return { status: "blocked", number: null };
  }
  const bug = bugForStrand(bugs, st.tip, root, Boolean(parked));
  try {
    const commits = revListWithSubjects(root, "HEAD", parked ? parked.parkedTip : STAGING_BRANCH);
    const refs = orderedIssueNumbers(commits);
    if (bug) return await updateMergeBlockedBug({ gh, bug, st, kind, refs, detail, rejected, watchdog, repairFailures, parked });
    return await fileMergeBlockedBug({ gh, st, kind, refs, detail, rejected, watchdog, repairFailures, errOut, parked });
  } catch (e) {
    errOut.write(`AFK queue: filing the merge-blocked bug failed — ${e?.message ?? e}; the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return { status: "blocked", number: bug?.number ?? null };
  }
}
