import assert from "node:assert/strict";
import { afksyncGit, preflight, classifyMergeFailure } from "./afksync-base.mjs";
import { runPhaseGates } from "./afksync-gates.mjs";
import { refusedResult, land } from "./afksync-landing.mjs";
import { attemptGatedRebase } from "./afksync-rebase.mjs";
import { reconcileNonFf } from "./afksync-merge.mjs";
import { printRefusal } from "./afksync-refusal.mjs";

export async function reconcileFallbackLanding({ root, branch, hostBranch, commits, preMergeHead, gateConfigs, out, deleteOnSuccess, onLanded, landedTickets = null, declaredRed = null }) {
  assert(Number.isInteger(commits), `the fallback reconcile lands ${JSON.stringify(commits)} commit(s) of ${branch} after the fast-forward refused`);
  assert(gateConfigs instanceof Map, `the fallback reconcile lands ${branch} under the same resolved gate configurations the failed fast-forward already ran, and they arrived as ${typeof gateConfigs}`);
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
  assert(typeof merge === "object" && merge !== null, `the failed fast-forward is classified from git's own ${JSON.stringify(merge)}, which is what decides whether the rebase path is the right one`);
  assert(gateConfigs instanceof Map, `the failed fast-forward falls back through the same resolved gate configurations the publish runs, and they arrived as ${typeof gateConfigs}`);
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
  assert(typeof re.stderr === "string", `the re-check refusal carries the sync's own preflight output (${JSON.stringify(re.stderr?.slice(0, 60))}), which is why the boundary will not publish`);
  assert(typeof merge.stderr === "string", `the re-check refusal also carries the failed merge's output (${JSON.stringify(merge.stderr?.slice(0, 60))}), so the human has both halves`);
  return { kind: "preflight", repair: re.stderr, mergeErr: merge.stderr, detail: re.stderr };
}

export function refusalFromMerge({ kind, merge }) {
  assert(typeof kind === "string" && kind.length > 0, `the merge refusal is filed under the kind ${JSON.stringify(kind)} git's output did not match`);
  assert(typeof merge.stderr === "string", `the unrecognized merge refusal carries git's real output (${JSON.stringify(merge.stderr?.slice(0, 60))}) as the diagnosis`);
  return {
    kind,
    repair: "the merge failed for an unrecognized reason — git's real output below is the diagnosis; work through the steps under it by hand.",
    mergeErr: merge.stderr,
    detail: merge.stderr,
  };
}

export function reportRefused({ branch, hostBranch, refusal, commits, out, fallbackKind = null }) {
  assert(refusal && typeof refusal === "object", `the refusal the boundary reports arrived as ${JSON.stringify(refusal)}, and it prints the repair the human has to run`);
  assert(Number.isInteger(commits), `the refusal is filed against the ${JSON.stringify(commits)} commit(s) the boundary would have published`);
  printRefusal({ branch, hostBranch, repair: refusal.repair, mergeErr: refusal.mergeErr, reds: refusal.reds ?? null, out });
  return refusedResult(refusal.kind ?? fallbackKind, commits, refusal.detail, refusal);
}

export async function publishGateRefusal({ root, branch, hostBranch, commits, gateConfigs, tree, commit, out, landedTickets = null }) {
  assert(typeof tree === "string" && tree.length > 0, `the publish gates judge the tree ${JSON.stringify(tree)} the boundary is about to publish`);
  assert(Number.isInteger(commits), `the publish gate's refusal is filed against the ${JSON.stringify(commits)} commit(s) on ${branch}`);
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
