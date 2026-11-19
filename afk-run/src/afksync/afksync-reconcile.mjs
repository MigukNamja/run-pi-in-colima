import { git, preflight, classifyMergeFailure } from "./afksync-base.mjs";
import { runPhaseGates } from "./afksync-gates.mjs";
import { refusedResult, land, attemptGatedRebase } from "./afksync-landing.mjs";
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

export async function containerVeto({ declaredRed, root, commit, out }) {
  if (declaredRed == null) return null;
  if (typeof declaredRed.check !== "function") {
    out.write("AFK sync: REFUSED — this launch declared its container red but the container check is missing from the boundary call (fail closed).\n");
    return {
      kind: "container",
      repair:
        "the launch declared its container red (a probe-red repair that did not go green), so this landing must be compared against that declaration — but the boundary was given no check to run. Fail closed: nothing publishes. This is a launcher wiring defect, not a tree problem; the refusal names it so the next run does not land unchecked.",
      mergeErr: null,
      detail: "the declared-red container check was not callable",
    };
  }
  let res = null;
  try {
    res = await declaredRed.check({ root, commit });
  } catch (e) {
    res = { grown: [`the container check crashed (${e?.message ?? e})`] };
  }
  const grown = Array.isArray(res?.grown) ? res.grown : ["the container check gave no verdict (fail closed)"];
  if (grown.length === 0) {
    out.write(`AFK sync: the declared-red container check passed — ${String(commit).slice(0, 12)} adds no failure the launch did not already have.\n`);
    return null;
  }
  out.write(`AFK sync: REFUSED — the container got worse than the launch's declared red: ${grown.join("; ")}.\n`);
  return {
    kind: "container",
    repair:
      "the launch's container probe was red and a repair did not turn it green, so this night continues on the recorded failures and refuses any landing that adds a new one. This candidate adds " +
      `${grown.join("; ")}. Fix the new failure (or land a fix that keeps the set no larger than the launch's) and let the boundary judge again — main never moves for a tree the container reads worse than its launch.`,
    mergeErr: null,
    detail: `the container got worse: ${grown.join("; ")}`,
  };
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
