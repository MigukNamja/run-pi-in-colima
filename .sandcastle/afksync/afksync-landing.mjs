import { git, revOf } from "./afksync-base.mjs";
import { rebaseLanding } from "./afksync-rebase.mjs";

export function nothingToSyncResult() {
  return { outcome: "nothing-to-sync", kind: null, deleted: false, commits: 0, detail: null };
}

export function refusedResult(kind, commits, detail, { repair = null, mergeErr = null } = {}) {
  return { outcome: "refused", kind, deleted: false, commits, detail, ...(repair ? { repair } : {}), ...(mergeErr ? { mergeErr } : {}) };
}

export function syncedResult({ deleted, commits, head, preMergeHead, via, rebaseFrom = null }) {
  return { outcome: "synced", kind: null, deleted, commits, detail: null, head, preMergeHead, via, rebaseFrom };
}

export function deleteStagingBranch({ root, branch, out }) {
  const del = git(["branch", "-d", branch], root);
  if (del.status === 0) return true;
  out.write(`WARNING: the merge landed but deleting ${branch} failed — \n${del.stderr.trim()}\n`);
  return false;
}

export function landedSummaryLine({ via, branch, hostBranch, commits, rebaseFrom = null, head = null }) {
  if (via === "rebase") {
    return `AFK sync: ${branch} rebased onto ${hostBranch}'s tip and landed by fast-forward (pre-rebase tip ${(rebaseFrom || "").slice(0, 12)} → landed ${(head || "").slice(0, 12)}; ${commits} commit${commits === 1 ? "" : "s"})`;
  }
  return via === "ff"
    ? `AFK sync: ${branch} fast-forwarded into ${hostBranch} (${commits} commit${commits === 1 ? "" : "s"})`
    : `AFK sync: ${branch} landed on ${hostBranch} via a gated non-ff reconcile merge (whole-tree gate green; ${commits} commit${commits === 1 ? "" : "s"})`;
}

export function landedStatusLine({ deleted, landed }) {
  return deleted
    ? `${landed}; staging branch deleted.\n`
    : `${landed}; staging branch KEPT (catch path — inspect before deleting).\n`;
}

export async function callOnLanded({ onLanded, preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom = null, out }) {
  if (typeof onLanded !== "function") return;
  try {
    await onLanded({ preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom, out });
  } catch (e) {
    out.write(`WARNING: the post-merge closure step threw (${e?.message ?? e}) — the merge has landed; a closure failure never fails the sync (the run-end report and the push straggler check surface what stayed open).\n`);
  }
}

export async function land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via, rebaseFrom = null }) {
  const deleted = deleteOnSuccess ? deleteStagingBranch({ root, branch, out }) : false;
  const head = headOrNull(root);
  const landed = landedSummaryLine({ via, branch, hostBranch, commits, rebaseFrom, head });
  out.write(landedStatusLine({ deleted, landed }));
  await callOnLanded({ onLanded, preMergeHead, head, branch, hostBranch, deleted, commits, via, rebaseFrom, out });
  return syncedResult({ deleted, commits, head, preMergeHead, via, rebaseFrom });
}

export function revCount(root, range) {
  return parseInt((git(["rev-list", "--count", range], root).stdout || "0").trim(), 10) || 0;
}

export function headOrNull(root) {
  return revOf(root, "HEAD") || null;
}

export function baseRangeHasCommits({ root, base, branch }) {
  const count = git(["rev-list", "--count", `${base || "HEAD"}..${branch}`], root);
  return count.status === 0 && parseInt((count.stdout || "0").trim(), 10) !== 0;
}

export function boundaryState({ root, branch, base, deleteOnSuccess }) {
  const haveBranch = git(["rev-parse", "--verify", "--quiet", branch], root);
  if (haveBranch.status !== 0) return null;
  if (!deleteOnSuccess && !baseRangeHasCommits({ root, base, branch })) return null;
  return {
    commits: revCount(root, `HEAD..${branch}`),
    preMergeHead: headOrNull(root),
  };
}

export async function attemptGatedRebase(args) {
  try {
    return await rebaseLanding(args);
  } catch (e) {
    args.out.write(`AFK sync: the gated rebase failed unexpectedly (${e?.message ?? e}) — one rebase attempt per boundary, so the boundary falls back to the gated reconcile merge.\n`);
    return { fallback: true };
  }
}
