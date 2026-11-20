import { git, preflight, classifyMergeFailure } from "./afksync-base.mjs";
import { runPhaseGates } from "./afksync-gates.mjs";
import { refusedResult, land } from "./afksync-landing.mjs";
import { attemptGatedRebase } from "./afksync-rebase.mjs";
import { reconcileNonFf } from "./afksync-merge.mjs";
import { printRefusal } from "./afksync-refusal.mjs";

export async function reconcileFallbackLanding({ root, branch, hostBranch, commits, preMergeHead, gateConfigs, out, deleteOnSuccess, onLanded, landedTickets = null, declaredRed = null }) {
  let rec;
  try {
    rec = await reconcileNonFf({ root, branch, hostBranch, commits, gateConfigs, out, landedTickets, declaredRed });
  } catch (e) {
    rec = {
      kind: "unknown",
      repair: `the gated reconcile merge failed unexpectedly (${e?.message ?? e}) — the host branch was left untouched; the refusal stands.`,
      mergeErr: null,
      detail: String(e?.message ?? e),
    };
  }
  if (rec.outcome !== "synced") return reportRefused({ branch, hostBranch, refusal: rec, commits, out });
  return land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits, preMergeHead, via: "reconcile" });
}

export async function reconcileFailedFf({ root, syncPath, branch, hostBranch, commits, preMergeHead, gateConfigs, out, merge, deleteOnSuccess, onLanded, landedTickets = null, declaredRed = null }) {
  const re = preflight(syncPath, root);
  if (!re.ok) return reportRefused({ branch, hostBranch, refusal: preflightRecheckRefusal({ re, merge }), commits, out });
  const kind = classifyMergeFailure(merge.stderr);
  if (kind !== "non-ff") return reportRefused({ branch, hostBranch, refusal: refusalFromMerge({ kind, merge }), commits, out });
  const args = { root, branch, hostBranch, commits, preMergeHead, gateConfigs, out, landedTickets, deleteOnSuccess, onLanded, declaredRed };
  const rebase = await attemptGatedRebase(args);
  if (rebase.landed) return rebase.landed;
  if (rebase.refusal) return reportRefused({ branch, hostBranch, refusal: rebase.refusal, commits, out, fallbackKind: "unknown" });
  return reconcileFallbackLanding(args);
}

export function preflightRecheckRefusal({ re, merge }) {
  return { kind: "preflight", repair: re.stderr, mergeErr: merge.stderr, detail: re.stderr };
}

export function refusalFromMerge({ kind, merge }) {
  return {
    kind,
    repair: "the merge failed for an unrecognized reason — git's real output below is the diagnosis; work through the steps under it by hand.",
    mergeErr: merge.stderr,
    detail: merge.stderr,
  };
}

export function reportRefused({ branch, hostBranch, refusal, commits, out, fallbackKind = null }) {
  printRefusal({ branch, hostBranch, repair: refusal.repair, mergeErr: refusal.mergeErr, reds: refusal.reds ?? null, out });
  return refusedResult(refusal.kind ?? fallbackKind, commits, refusal.detail, refusal);
}

export async function publishGateRefusal({ root, branch, hostBranch, commits, gateConfigs, tree, commit, out, landedTickets = null }) {
  try {
    const pub = await runPhaseGates({ phase: "publish", gateConfigs, args: { root, tree, branch, hostBranch, commit, landedTickets }, out });
    if (!pub) return null;
    return reportRefused({ branch, hostBranch, refusal: pub.refusal, commits, out, fallbackKind: pub.gate.refusalKind });
  } catch (e) {
    return reportRefused({
      branch,
      hostBranch,
      refusal: {
        repair: `a publish gate failed unexpectedly (${e?.message ?? e}) — the host branch was left untouched; the refusal stands.`,
        mergeErr: null,
        detail: String(e?.message ?? e),
      },
      fallbackKind: "unknown",
      commits,
      out,
    });
  }
}
