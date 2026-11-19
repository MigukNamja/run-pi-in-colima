import { endOfRunSync, STAGING_BRANCH } from "./afksync.mjs";
import { gitOut } from "./afkgit.mjs";
import { bugForStrand, findOpenMergeBlockedBugs, mergeBlockedFailures } from "./afkbugbody.mjs";
import { declineStopReason, startupDecline } from "./afkparkdecline.mjs";
import { seedStartupStrand } from "./afkparkflow.mjs";
import { stagingStranded } from "./afkq-setup.mjs";
import { hostOnlyRefusal } from "./afkq-summary.mjs";
import { sweepMergeBlockedBugs } from "./afkq-sweep.mjs";

export async function sweepStartupBugs({ gh, root, errOut }) {
  try {
    await sweepMergeBlockedBugs({ gh, root, errOut });
  } catch (e) {
    errOut.write(`AFK queue: the startup merge-blocked sweep failed (${e?.message ?? e}) — it retries pre-pick; the invocation continues.\n`);
  }
}

export function cleanStartupStrand({ startState, errOut }) {
  if (startState.stranded) return false;
  if (startState.stale && startState.cleaned) {
    errOut.write(`AFK queue: a stale staging branch (already merged into main) was removed — \`${STAGING_BRANCH}\` is fully on main.\n`);
  }
  return true;
}

export async function startupBoundarySync({ syncArgs, state, errOut }) {
  let startup = null;
  try {
    startup = await endOfRunSync({ ...syncArgs, deleteOnSuccess: true });
  } catch (e) {
    errOut.write(`AFK queue: the startup boundary sync crashed (${e?.message ?? e}) — treating it as a refusal; the exit hook files the merge-blocked bug.\n`);
    state.lastRefusal = { kind: "unknown", detail: `startup sync crashed: ${e?.message ?? e}` };
  }
  return startup;
}

export function skippedForDirtyHost({ startup, syncArgs, errOut }) {
  if (startup?.outcome !== "refused" || startup.kind !== "preflight" || !syncArgs?.gateStaging) return false;
  errOut.write(`AFK queue: the host tree is dirty at startup, so the land of ${STAGING_BRANCH} is skipped — the night keeps building on staging and the end-of-run landing retries.\n`);
  return true;
}

export function absorbStartupOutcome({ startup, state, summary, errOut, syncArgs = null }) {
  if (startup?.outcome === "synced") {
    summary.landed++;
    state.strand = null;
    state.carriedFailures = 0;
    errOut.write("AFK queue: the stranded commits landed via the boundary's own sync (fast-forward or gated reconcile merge) — no absorb session needed.\n");
    return;
  }
  if (skippedForDirtyHost({ startup, syncArgs, errOut })) return;
  if (startup?.outcome === "refused" || startup === null) {
    if (startup?.outcome === "refused") state.lastRefusal = { kind: startup.kind ?? "unknown", detail: startup.detail ?? startup.kind };
    const kind = state.lastRefusal?.kind ?? "unknown";
    if (hostOnlyRefusal(kind)) {
      summary.failed++;
      state.startupStop = {
        stopReason: `sync refused (${kind}) at startup — the host cannot land, so no session is spent`,
        exitCode: 1,
      };
      errOut.write(
        `AFK queue: ${STAGING_BRANCH} is stranded and the boundary's own sync refused (${kind}) — that refusal is not something a session can repair, so the invocation stops here rather than spending one and re-running the whole-tree gate.\n`,
      );
      return;
    }
    const decline = syncArgs ? startupDecline({ root: syncArgs.repoRoot, state, refusal: state.lastRefusal ?? { kind } }) : null;
    if (decline) {
      summary.failed++;
      state.startupStop = { stopReason: declineStopReason(decline), exitCode: 1 };
      errOut.write(`AFK queue: ${state.startupStop.stopReason} — carried from an earlier night.\n`);
      return;
    }
    state.pendingAbsorb = true;
    errOut.write(
      `AFK queue: ${STAGING_BRANCH} is stranded and the boundary's own sync refused (${kind}) — the first session absorbs main into the staging branch (merge or rebase) before any pick.\n`,
    );
  }
}

export async function startupReconcile({ gh, root, syncArgs, state, summary, errOut }) {
  await sweepStartupBugs({ gh, root, errOut });
  const startState = stagingStranded(root);
  if (cleanStartupStrand({ startState, errOut })) return;
  const tip = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  await seedStartupStrand({ root, state, carried: async () => mergeBlockedFailures((bugForStrand(await findOpenMergeBlockedBugs(gh), tip, root) ?? {}).body) });
  const startup = await startupBoundarySync({ syncArgs, state, errOut });
  absorbStartupOutcome({ startup, state, summary, errOut, syncArgs });
}
