import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { git, revOf } from "./afksync-base.mjs";
import { runPhaseGates } from "./afksync-gates.mjs";
import { land, headOrNull } from "./afksync-landing.mjs";
import { checkCapability } from "./afksync-mergedtree.mjs";
import { containerVeto } from "./afksync-containerveto.mjs";

export function rebaseFallbackNote(out, why) {
  out.write(`AFK sync: ${why} — one rebase attempt per boundary, so the boundary falls back to the gated reconcile merge.\n`);
}

export function rebaseInputRefusal() {
  return {
    kind: "plumbing",
    repair: `reading the rebase inputs failed (main's tip, the staging tip, or the merge base is unreadable) — git's real output above the guide; no rebase was attempted.`,
    mergeErr: null,
    detail: "rebase inputs unreadable",
  };
}

export async function rebaseGateVerdict({ root, branch, hostBranch, mainTip, rebasedTip, rebasedTree, gateConfigs, out, landedTickets }) {
  try {
    const phases = await runPhaseGates({
      phase: "publish",
      gateConfigs,
      args: {
        root,
        tree: rebasedTree,
        branch,
        hostBranch,
        commit: rebasedTip,
        landedTickets,
        gateKeys: { tip: rebasedTip, head: mainTip, tree: rebasedTree },
        treeKeyed: true,
        rebase: true,
      },
      out,
    });
    if (!phases) return { rebasedTip, rebasedTree };
    return { refusal: { ...phases.refusal, kind: phases.refusal.kind ?? phases.gate.refusalKind } };
  } catch (e) {
    return {
      refusal: {
        kind: "unknown",
        repair: `a publish gate over the rebased tree failed unexpectedly (${e?.message ?? e}) — the host branch was left untouched; the refusal stands.`,
        mergeErr: null,
        detail: String(e?.message ?? e),
      },
    };
  }
}

export async function rebaseTreeOntoMain({ root, branch, hostBranch, mainTip, stagingTip, base, gateConfigs, out, landedTickets }) {
  const wtBase = `afk-rebase-${process.pid}-${Date.now().toString(36)}`;
  const wt = join(root, "tmp", wtBase);
  let wtActive = false;
  const cleanup = () => {
    if (!wtActive) return;
    git(["rebase", "--abort"], wt);
    git(["worktree", "remove", "--force", "--force", wt], root);
    rmSync(wt, { recursive: true, force: true });
    wtActive = false;
  };
  try {
    const added = git(["worktree", "add", "--lock", "--detach", wt, stagingTip], root);
    wtActive = added.status === 0 && existsSync(wt);
    if (!wtActive) return { fallback: `the rebase worktree for ${branch} could not be created under tmp/` };
    const rebased = git(["rebase", "--onto", mainTip, base], wt);
    if (rebased.status !== 0) {
      cleanup();
      return { fallback: `the rebase of ${branch} onto ${hostBranch}'s tip did not apply cleanly` };
    }
    const rebasedTip = revOf(wt, "HEAD");
    const rebasedTree = revOf(wt, "HEAD^{tree}");
    if (!rebasedTip || !rebasedTree) {
      cleanup();
      return { fallback: `the rebased tip of ${branch} could not be read back` };
    }
    return await rebaseGateVerdict({ root, branch, hostBranch, mainTip, rebasedTip, rebasedTree, gateConfigs, out, landedTickets });
  } finally {
    cleanup();
  }
}

export function rebaseInputs({ root, branch, hostBranch }) {
  return {
    mainTip: headOrNull(root),
    stagingTip: revOf(root, branch),
    base: (git(["merge-base", hostBranch, branch], root).stdout || "").trim(),
  };
}

export async function fastForwardRebasedLanding({ root, branch, hostBranch, work, out, commits, preMergeHead, deleteOnSuccess, onLanded, stagingTip, declaredRed }) {
  const rebasedVeto = await containerVeto({ declaredRed, root, commit: work.rebasedTip, out });
  if (rebasedVeto) return { refusal: rebasedVeto };
  const keepsOwnTip = `${branch} keeps the agent's own tip ${stagingTip}`;
  const ff = git(["merge", "--ff-only", work.rebasedTip], root);
  if (ff.status !== 0) {
    rebaseFallbackNote(out, `${hostBranch} could not fast-forward to the rebased tip, and ${keepsOwnTip}`);
    return { fallback: true };
  }
  const moved = git(["branch", "-f", branch, work.rebasedTip], root);
  if (moved.status !== 0) {
    out.write(`WARNING: ${hostBranch} landed on the rebased tip ${work.rebasedTip}, but moving ${branch} onto it failed (${moved.stderr.trim()}) — ${keepsOwnTip}, so nothing is deleted.\n`);
  }
  return { landed: await land({ root, branch, hostBranch, deleteOnSuccess: moved.status === 0 && deleteOnSuccess, onLanded, out, commits, preMergeHead, via: "rebase", rebaseFrom: stagingTip }) };
}

export async function rebaseLanding({ root, branch, hostBranch, commits, preMergeHead, gateConfigs, out, landedTickets, deleteOnSuccess, onLanded, declaredRed = null }) {
  const capability = checkCapability({ root, gate: gateConfigs.get("suite") });
  if (capability) return { refusal: capability };
  const inputs = rebaseInputs({ root, branch, hostBranch });
  if (!inputs.mainTip || !inputs.stagingTip || !inputs.base) return { refusal: rebaseInputRefusal() };
  mkdirSync(join(root, "tmp"), { recursive: true });
  const work = await rebaseTreeOntoMain({ root, branch, hostBranch, ...inputs, gateConfigs, out, landedTickets });
  if (work.fallback) {
    rebaseFallbackNote(out, work.fallback);
    return { fallback: true };
  }
  if (work.refusal) return { refusal: work.refusal };
  return fastForwardRebasedLanding({ root, branch, hostBranch, work, out, commits, preMergeHead, deleteOnSuccess, onLanded, stagingTip: inputs.stagingTip, declaredRed });
}

export async function attemptGatedRebase(args) {
  try {
    return await rebaseLanding(args);
  } catch (e) {
    args.out.write(`AFK sync: the gated rebase failed unexpectedly (${e?.message ?? e}) — one rebase attempt per boundary, so the boundary falls back to the gated reconcile merge.\n`);
    return { fallback: true };
  }
}
