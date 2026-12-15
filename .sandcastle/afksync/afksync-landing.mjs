import assert from "node:assert/strict";
import { afksyncGit, revOf } from "./afksync-base.mjs";

export function nothingToSyncResult() {
  const result = { outcome: "nothing-to-sync", kind: null, deleted: false, commits: 0, detail: null };
  assert(result.outcome === "nothing-to-sync" && result.deleted === false && result.commits === 0, `a nothing-to-sync result tells the boundary's report that nothing landed — outcome ${result.outcome}, deleted ${result.deleted}, commits ${result.commits} — and the report reads those three fields off this record`);
  assert(result.kind === null && result.detail === null, `nothing to sync names neither a landing kind (${result.kind}) nor a detail line (${result.detail}); the report prints the detail only when the sync did something`);
  return result;
}

export function refusedResult(kind, commits, detail, { repair = null, mergeErr = null, failing = null } = {}) {
  assert(typeof detail === "string" || detail === null, `refusedResult records why the sync refused as ${JSON.stringify(detail)}, and the run-end report reads that string back off the record`);
  assert(repair === null || typeof repair === "string", `refusedResult hands the repair session ${JSON.stringify(repair)} as text; a non-string repair prints into the refusal as [object Object]`);
  return { outcome: "refused", kind, deleted: false, commits, detail, ...(repair ? { repair } : {}), ...(mergeErr ? { mergeErr } : {}), ...(failing ? { failing } : {}) };
}

export function syncedResult({ deleted, commits, head, preMergeHead, via, rebaseFrom = null }) {
  assert(via === "ff" || via === "rebase" || via === "reconcile", `syncedResult names how the work landed (${JSON.stringify(via)}), and the run-end report spells only those three`);
  assert(typeof deleted === "boolean", `syncedResult records whether the staging branch went away as ${typeof deleted}; the boundary's catch path keeps it and says so`);
  return { outcome: "synced", kind: null, deleted, commits, detail: null, head, preMergeHead, via, rebaseFrom };
}

export function deleteStagingBranch({ root, branch, out }) {
  assert(typeof branch === "string" && branch.length > 0, `deleteStagingBranch deletes ${JSON.stringify(branch)} under ${JSON.stringify(root)}; an empty name would ask git to delete the checked-out branch`);
  const del = afksyncGit(["branch", "-d", branch], root);
  assert(typeof del.status === "number", `git answered ${JSON.stringify(del.status)} to the delete of ${branch}; a status the boundary cannot read is a delete that did not happen`);
  if (del.status === 0) return true;
  out.write(`WARNING: the merge landed but deleting ${branch} failed — \n${del.stderr.trim()}\n`);
  return false;
}

export function landedSummaryLine({ via, branch, hostBranch, commits, rebaseFrom = null, head = null }) {
  assert(typeof branch === "string" && branch.length > 0, `landedSummaryLine names the branch that landed into ${JSON.stringify(hostBranch)} as ${JSON.stringify(branch)}; the banner is the only place the run says what reached the host`);
  assert(Number.isInteger(commits), `landedSummaryLine counts ${JSON.stringify(commits)} commit(s) landing on ${JSON.stringify(hostBranch)}, and the count came from the boundary's rev-list`);
  const plural = commits === 1 ? "" : "s";
  if (via === "rebase") {
    return `AFK sync: ${branch} rebased onto ${hostBranch}'s tip and landed by fast-forward (pre-rebase tip ${(rebaseFrom || "").slice(0, 12)} → landed ${(head || "").slice(0, 12)}; ${commits} commit${plural})`;
  }
  return via === "ff"
    ? `AFK sync: ${branch} fast-forwarded into ${hostBranch} (${commits} commit${plural})`
    : `AFK sync: ${branch} landed on ${hostBranch} via a gated non-ff reconcile merge (whole-tree gate green; ${commits} commit${plural})`;
}

export function landedStatusLine({ deleted, landed }) {
  assert(typeof landed === "string" && landed.length > 0, `landedStatusLine appends the staging branch's fate to the ${JSON.stringify(landed)} banner, so a banner that is not text would print nothing`);
  assert(typeof deleted === "boolean", `landedStatusLine was told deleted=${JSON.stringify(deleted)}; only the boundary's own delete answer is a yes or a no`);
  return deleted
    ? `${landed}; staging branch deleted.\n`
    : `${landed}; staging branch KEPT (catch path — inspect before deleting).\n`;
}

export async function callOnLanded({ onLanded, preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom = null, out }) {
  if (typeof onLanded !== "function") return;
  assert(head === null || typeof head === "string", `callOnLanded hands the post-merge closure the landed tip ${JSON.stringify(head)}; headOrNull answers null on a tree with no commits yet`);
  assert(typeof out.write === "function", `callOnLanded reports a closure failure to ${JSON.stringify(typeof out.write)}; the warning has to reach the same stream the sync writes to`);
  try {
    await onLanded({ preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom, out });
  } catch (e) {
    out.write(`WARNING: the post-merge closure step threw (${e?.message ?? e}) — the merge has landed; a closure failure never fails the sync (the run-end report and the push straggler check surface what stayed open).\n`);
  }
}

export async function land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via, rebaseFrom = null }) {
  assert(typeof root === "string" && root.length > 0, `land merges ${JSON.stringify(branch)} into ${JSON.stringify(hostBranch)} under ${JSON.stringify(root)}; every git call in the landing runs there`);
  const deleted = deleteOnSuccess ? deleteStagingBranch({ root, branch, out }) : false;
  const head = headOrNull(root);
  assert(head === null || typeof head === "string", `land recorded the post-merge tip as ${JSON.stringify(head)}, which is what syncedResult hands the run-end report as the landing's head`);
  const landed = landedSummaryLine({ via, branch, hostBranch, commits, rebaseFrom, head });
  out.write(landedStatusLine({ deleted, landed }));
  await callOnLanded({ onLanded, preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom, out });
  return syncedResult({ deleted, commits, head, preMergeHead, via, rebaseFrom });
}

export function revCount(root, range) {
  assert(typeof root === "string" && root.length > 0, `revCount counts ${JSON.stringify(range)} under ${JSON.stringify(root)}, and the caller builds the range from the pinned main`);
  assert(typeof range === "string" && range.length > 0, `revCount asked for ${JSON.stringify(range)}; an empty range would count the whole tree`);
  return parseInt((afksyncGit(["rev-list", "--count", range], root).stdout || "0").trim(), 10) || 0;
}

export function headOrNull(root) {
  assert(typeof root === "string" && root.length > 0, `headOrNull reads the tip of ${JSON.stringify(root)}, which the boundary resolves from the repo root before it lands anything`);
  const head = revOf(root, "HEAD") || null;
  assert(head === null || /^[0-9a-f]{7,64}$/.test(head), `headOrNull read HEAD of ${JSON.stringify(root)} as ${JSON.stringify(head)}; the landing records this as the pre-merge tip, and anything that is not a sha attributes the landing to no commit`);
  return head;
}

export function baseRangeHasCommits({ root, base, branch }) {
  assert(typeof branch === "string" && branch.length > 0, `baseRangeHasCommits compares the staging branch ${JSON.stringify(branch)} against ${JSON.stringify(base || "HEAD")}, and an empty branch name compares the wrong tree`);
  const count = afksyncGit(["rev-list", "--count", `${base || "HEAD"}..${branch}`], root);
  const parsed = parseInt((count.stdout || "0").trim(), 10);
  assert(!Number.isNaN(parsed), `git answered ${JSON.stringify(count.stdout)} to the rev-list of ${branch} against ${base || "HEAD"}, and a count that is not a number reads as ${parsed}: the boundary would call a real range empty`);
  return count.status === 0 && parsed !== 0;
}

export function boundaryState({ root, branch, base, deleteOnSuccess }) {
  assert(typeof branch === "string" && branch.length > 0, `boundaryState looks for the staging branch ${JSON.stringify(branch)} under ${JSON.stringify(root)}, and the sync lands nothing without knowing where its work is`);
  const haveBranch = afksyncGit(["rev-parse", "--verify", "--quiet", branch], root);
  assert(typeof haveBranch.status === "number", `git answered ${JSON.stringify(haveBranch.status)} to the verify of ${branch}; a status the boundary cannot read is a boundary it did not have`);
  if (haveBranch.status !== 0) return null;
  if (!deleteOnSuccess && !baseRangeHasCommits({ root, base, branch })) return null;
  return {
    commits: revCount(root, `HEAD..${branch}`),
    preMergeHead: headOrNull(root),
  };
}
