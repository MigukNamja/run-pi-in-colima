import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afksyncGit, revOf } from "./afksync-base.mjs";
import { runPhaseGates } from "./afksync-gates.mjs";
import { land, headOrNull } from "./afksync-landing.mjs";
import { checkCapability } from "./afksync-mergedtree.mjs";
import { containerVeto } from "./afksync-containerveto.mjs";

export function rebaseFallbackNote(out, why) {
  assert(typeof why === "string" && why !== "", `the boundary tells the human "${why?.slice(0, 60)}" is why it gives up on the rebase and falls back to the gated reconcile merge`);
  assert(typeof out?.write === "function", `the note goes to ${JSON.stringify(typeof out)}, which is where the boundary's own reporting is written`);
  out.write(`AFK sync: ${why} — one rebase attempt per boundary, so the boundary falls back to the gated reconcile merge.\n`);
}

export async function rebaseGateVerdict({ root, branch, hostBranch, mainTip, rebasedTip, rebasedTree, gateConfigs, out, landedTickets }) {
  assert(typeof rebasedTree === "string" && rebasedTree !== "", `the publish gates judge the rebased tree ${JSON.stringify(rebasedTree)}, not the staging branch's own tip`);
  assert(gateConfigs instanceof Map, `the rebased tree is judged under the same resolved gate configurations the failed fast-forward carried, and they arrived as ${typeof gateConfigs}`);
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
  assert(typeof root === "string" && root !== "", `the throwaway rebase worktree is created under ${JSON.stringify(root)}, the judged tree's own tmp/`);
  assert(typeof base === "string" && base !== "", `the rebase replays ${JSON.stringify(base)}, the merge base of ${hostBranch} and ${branch}, onto main's tip`);
  const wtBase = `afk-rebase-${process.pid}-${Date.now().toString(36)}`;
  const wt = join(root, "tmp", wtBase);
  let wtActive = false;
  const cleanup = () => {
    assert(!wtActive || wt.startsWith(join(root, "tmp")), `the rebase tears down ${JSON.stringify(wt)} only because it created it, and a worktree under tmp/ that it did not create is never removed`);
    if (!wtActive) return;
    afksyncGit(["rebase", "--abort"], wt);
    afksyncGit(["worktree", "remove", "--force", "--force", wt], root);
    rmSync(wt, { recursive: true, force: true });
    assert(!existsSync(wt), `the throwaway worktree ${JSON.stringify(wt)} is gone once cleanup runs, and a rebase attempt leaves nothing of itself under the tree's tmp/`);
    wtActive = false;
  };
  try {
    const added = afksyncGit(["worktree", "add", "--lock", "--detach", wt, stagingTip], root);
    wtActive = added.status === 0 && existsSync(wt);
    if (!wtActive) return { fallback: `the rebase worktree for ${branch} could not be created under tmp/` };
    const rebased = afksyncGit(["rebase", "--onto", mainTip, base], wt);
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
  assert(typeof branch === "string" && branch !== "", `the rebase reads the staging tip of ${JSON.stringify(branch)}, which is what gets replayed onto main`);
  const base = (afksyncGit(["merge-base", hostBranch, branch], root).stdout || "").trim();
  assert(base === "" || base.length >= 7, `the merge base of ${hostBranch} and ${branch} reads back as ${JSON.stringify(base)}, and an unreadable one is why the caller refuses before spending a worktree`);
  return {
    mainTip: headOrNull(root),
    stagingTip: revOf(root, branch),
    base,
  };
}

export async function fastForwardRebasedLanding({ root, branch, hostBranch, work, out, commits, preMergeHead, deleteOnSuccess, onLanded, stagingTip, declaredRed }) {
  assert(work && typeof work === "object", `the fast-forward lands ${JSON.stringify(work)}, which is what the rebase produced for ${branch}`);
  assert(typeof work.rebasedTip === "string" && work.rebasedTip !== "", `${hostBranch} is fast-forwarded to the rebased tip ${JSON.stringify(work.rebasedTip)}`);
  const rebasedVeto = await containerVeto({ declaredRed, root, commit: work.rebasedTip, out });
  if (rebasedVeto) return { refusal: rebasedVeto };
  const keepsOwnTip = `${branch} keeps the agent's own tip ${stagingTip}`;
  const ff = afksyncGit(["merge", "--ff-only", work.rebasedTip], root);
  if (ff.status !== 0) {
    rebaseFallbackNote(out, `${hostBranch} could not fast-forward to the rebased tip, and ${keepsOwnTip}`);
    return { fallback: true };
  }
  const moved = afksyncGit(["branch", "-f", branch, work.rebasedTip], root);
  if (moved.status !== 0) {
    out.write(`WARNING: ${hostBranch} landed on the rebased tip ${work.rebasedTip}, but moving ${branch} onto it failed (${moved.stderr.trim()}) — ${keepsOwnTip}, so nothing is deleted.\n`);
  }
  return { landed: await land({ root, branch, hostBranch, deleteOnSuccess: moved.status === 0 && deleteOnSuccess, onLanded, out, commits, preMergeHead, via: "rebase", rebaseFrom: stagingTip }) };
}

export async function rebaseLanding({ root, branch, hostBranch, commits, preMergeHead, gateConfigs, out, landedTickets, deleteOnSuccess, onLanded, declaredRed = null }) {
  assert(gateConfigs instanceof Map, `the gated rebase runs the publish gates under their resolved configurations, and they arrived as ${typeof gateConfigs}`);
  const capability = checkCapability({ root, gate: gateConfigs.get("suite") });
  if (capability) return { refusal: capability };
  const inputs = rebaseInputs({ root, branch, hostBranch });
  if (!inputs.mainTip || !inputs.stagingTip || !inputs.base) {
    return {
      refusal: {
        kind: "plumbing",
        repair: `reading the rebase inputs failed (main's tip, the staging tip, or the merge base is unreadable) — git's real output above the guide; no rebase was attempted.`,
        mergeErr: null,
        detail: "rebase inputs unreadable",
      },
    };
  }
  assert(inputs.base.length >= 7, `the rebase replays the merge base ${JSON.stringify(inputs.base)} of ${hostBranch} and ${branch}, and no unreadable input reaches the throwaway worktree`);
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
  assert(args && typeof args.out === "object" && args.out !== null, `the rebase attempt writes its unexpected failure to ${JSON.stringify(typeof args?.out)}, the boundary's own reporting`);
  assert(typeof args?.root === "string" && args.root !== "", `the gated rebase runs in ${JSON.stringify(args?.root)}, where its throwaway worktree is created and torn down`);
  try {
    return await rebaseLanding(args);
  } catch (e) {
    args.out.write(`AFK sync: the gated rebase failed unexpectedly (${e?.message ?? e}) — one rebase attempt per boundary, so the boundary falls back to the gated reconcile merge.\n`);
    return { fallback: true };
  }
}
