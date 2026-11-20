import { git } from "./afksync-base.mjs";
import { runPhaseGates } from "./afksync-gates.mjs";
import { checkCapability, probeMergedTree } from "./afksync-mergedtree.mjs";
import { containerVeto } from "./afksync-containerveto.mjs";
import { reconcileSubject } from "./afksync-refusal.mjs";

export function performMerge({ root, branch, hostBranch, commits }) {
  const subject = reconcileSubject(root, branch, hostBranch, commits);
  const real = git(["merge", "--no-ff", "-m", subject, branch], root);
  if (real.status === 0) return null;
  const mid = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root);
  if (mid.status === 0) {
    git(["merge", "--abort"], root);
    const stillMid = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root);
    return {
      kind: "hook",
      repair:
        "the reconcile merge was refused after it started (a pre-merge-commit gate failed — most likely the gitleaks scan) and was aborted; git's real output is below. " +
        "Never bypass the gate (--no-verify): the secret-scan CI workflow remains the floor.",
      mergeErr: real.stderr + (stillMid.status === 0 ? "\nWARNING: MERGE_HEAD survived the abort — finish or undo the merge by hand." : ""),
      detail: real.stderr.trim(),
    };
  }
  return {
    kind: "merge",
    repair:
      "the reconcile merge refused before it started (an untracked file would be overwritten, or a git lock is held) — nothing was merged and the tree is unchanged; " +
      "git's real output below is the diagnosis. Clear the named collision or lock, then re-run the launcher.",
    mergeErr: real.stderr,
    detail: real.stderr.trim(),
  };
}

export async function mergedTreeVeto({ root, tree, declaredRed, out }) {
  const candidate = declaredRed == null ? null : git(["commit-tree", tree, "-p", "HEAD", "-m", "afk: declared-red candidate"], root);
  const candidateSha = (candidate?.stdout ?? "").trim();
  const candidateRef = "refs/afk/declared-red-candidate";
  if (candidateSha) git(["update-ref", candidateRef, candidateSha], root);
  try {
    return await containerVeto({ declaredRed, root, commit: candidateSha, out });
  } finally {
    if (candidateSha) git(["update-ref", "-d", candidateRef], root);
  }
}

export async function reconcileNonFf({ root, branch, hostBranch, commits, gateConfigs, out, landedTickets = null, declaredRed = null }) {
  const capability = checkCapability({ root, gate: gateConfigs.get("suite") });
  if (capability) return capability;
  const probed = probeMergedTree({ root, branch, hostBranch });
  if (probed.refusal) return probed.refusal;
  const phases = await runPhaseGates({ phase: "publish", gateConfigs, args: { root, tree: probed.tree, branch, hostBranch, landedTickets }, out });
  if (phases) return phases.refusal;
  const mergedVeto = await mergedTreeVeto({ root, tree: probed.tree, declaredRed, out });
  if (mergedVeto) return mergedVeto;
  const merged = performMerge({ root, branch, hostBranch, commits });
  if (merged) return merged;
  return { outcome: "synced", via: "reconcile" };
}
