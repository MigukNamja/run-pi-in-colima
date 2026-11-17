import { gitOut, orderedIssueNumbers, revListWithSubjects, stagingAhead } from "./afkgit.mjs";
import { bugForStrand, findOpenMergeBlockedBugs, MERGE_BLOCKED_TITLE, mergeBlockedBody, mergeBlockedComment, mergeBlockedFailures, mergeBlockedTips } from "./afkbugbody.mjs";
import { mergeBlockedLabel, STAGING_BRANCH } from "./afksync.mjs";

async function updateMergeBlockedBug({ gh, bug, st, kind, refs, detail, rejected, watchdog, repairFailures, parked = null }) {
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
  const raw = await gh(["issue", "create", "--title", `${MERGE_BLOCKED_TITLE} — ${kind}`, "--body", mergeBlockedBody({ tip: st.tip, count: st.count, kind, refs, detail, rejected, watchdog, repairFailures, update: true, parked }), "--label", mergeBlockedLabel(kind)]);
  const number = Number(String(raw).match(/issues\/(\d+)/)?.[1]);
  errOut.write(`AFK queue: stranded commits on ${parked ? parked.ref : STAGING_BRANCH} (tip ${st.tip.slice(0, 7)}, ${st.count} commit${st.count === 1 ? "" : "s"}) — merge-blocked bug ${Number.isFinite(number) ? `#${number} filed` : "created"} (label ${mergeBlockedLabel(kind)}).\n`);
  return { status: "filed", number: Number.isFinite(number) ? number : null };
}

function strandAhead(root, parked) {
  if (!parked) return stagingAhead(root);
  return { exists: true, tip: parked.parkedTip, count: Number(gitOut(["rev-list", "--count", `HEAD..${parked.parkedTip}`], root)) || 0 };
}

export async function fileOrUpdateMergeBlockedBug({ gh, root, kind, detail, rejected, watchdog = null, repairFailures, errOut, parked = null }) {
  const st = strandAhead(root, parked);
  if (!st.exists || st.count === 0) return null;
  const commits = revListWithSubjects(root, "HEAD", parked ? parked.parkedTip : STAGING_BRANCH);
  const refs = orderedIssueNumbers(commits);
  let bugs = [];
  try {
    bugs = await findOpenMergeBlockedBugs(gh);
  } catch (e) {
    errOut.write(`AFK queue: the merge-blocked bug could not be filed — gh failed (${e?.message ?? e}); the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return { status: "blocked", number: null };
  }
  const bug = bugForStrand(bugs, st.tip, root, Boolean(parked));
  try {
    if (bug) return await updateMergeBlockedBug({ gh, bug, st, kind, refs, detail, rejected, watchdog, repairFailures, parked });
    return await fileMergeBlockedBug({ gh, st, kind, refs, detail, rejected, watchdog, repairFailures, errOut, parked });
  } catch (e) {
    errOut.write(`AFK queue: filing the merge-blocked bug failed — ${e?.message ?? e}; the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return { status: "blocked", number: bug?.number ?? null };
  }
}
