import assert from "node:assert/strict";
import { afksyncGit } from "./afksync-base.mjs";
import { runPhaseGates } from "./afksync-gates.mjs";
import { checkCapability, probeMergedTree } from "./afksync-mergedtree.mjs";
import { containerVeto } from "./afksync-containerveto.mjs";
import { reconcileSubject } from "./afksync-refusal.mjs";

export function performMerge({ root, branch, hostBranch, commits }) {
  assert(Number.isSafeInteger(commits) && commits >= 0, `performMerge writes the reconcile merge's subject with ${JSON.stringify(commits)} commits on the branch, the count the landed summary later prints, and a count that is not a non-negative whole number is not the number of commits the merge carried`);
  assert(typeof branch === "string" && branch.length > 0, `performMerge merges ${JSON.stringify(branch)} into the host branch and names it in the merge's subject, and a blank branch would merge nothing while reporting a reconcile the host branch never got`);
  const subject = reconcileSubject(root, branch, hostBranch, commits);
  const real = afksyncGit(["merge", "--no-ff", "-m", subject, branch], root);
  if (real.status === 0) return null;
  const mid = afksyncGit(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root);
  if (mid.status === 0) {
    afksyncGit(["merge", "--abort"], root);
    const stillMid = afksyncGit(["rev-parse", "-q", "--verify", "MERGE_HEAD"], root);
    return {
      kind: "hook",
      repair:
        "the reconcile merge was refused after it started (a pre-merge-commit gate failed — most likely the gitleaks scan) and was aborted; git's real output is below. " +
        "Never bypass the gate (--no-verify): the local hooks remain the floor.",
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
  assert(typeof tree === "string" && tree.length > 0, `mergedTreeVeto builds the declared-red candidate with commit-tree over ${JSON.stringify(tree)}, the tree the pre-check wrote from the merge of the two sides, and a blank tree would build a candidate that is not the merged tree the veto judges`);
  assert(declaredRed === null || typeof declaredRed === "object", `mergedTreeVeto only builds that candidate when the launch declared its container red, and what it declared arrived as ${typeof declaredRed}; the container check reads the declaration's own check off it, so a value that is neither nothing nor an object is read as a declaration it cannot honour`);
  const candidate = declaredRed == null ? null : afksyncGit(["commit-tree", tree, "-p", "HEAD", "-m", "afk: declared-red candidate"], root);
  const candidateSha = (candidate?.stdout ?? "").trim();
  const candidateRef = "refs/afk/declared-red-candidate";
  if (candidateSha) afksyncGit(["update-ref", candidateRef, candidateSha], root);
  try {
    return await containerVeto({ declaredRed, root, commit: candidateSha, out });
  } finally {
    if (candidateSha) afksyncGit(["update-ref", "-d", candidateRef], root);
  }
}

export async function reconcileNonFf({ root, branch, hostBranch, commits, gateConfigs, out, landedTickets = null, declaredRed = null }) {
  assert(gateConfigs instanceof Map, `reconcileNonFf reads the suite gate's config out of gateConfigs with .get(), and the boundary builds every landing gate's config as a Map keyed by gate id; anything else throws inside the landing whose whole job is to report a refusal`);
  assert(typeof root === "string" && root.length > 0, `reconcileNonFf gates and merges in ${JSON.stringify(root)}, and a blank repo path would gate and merge a tree that is not this run's checkout`);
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
