import assert from "node:assert/strict";
import { endOfRunSync, STAGING_BRANCH } from "../afksync.mjs";
import { seedStartupStrand } from "../afkparkflow.mjs";
import { stagingStranded } from "./afkq-setup.mjs";
import { crashRefusal, hostOnlyRefusal, refusalKind } from "./afkq-summary.mjs";
import { sweepMergeBlockedBugs } from "./afkq-sweep.mjs";

export async function sweepStartupBugs({ gh, root, errOut }) {
  assert(typeof root === "string" && root !== "", `sweepStartupBugs' root is ${JSON.stringify(root)}; the sweep walks the repo and files against it`);
  assert(typeof gh === "function", `sweepStartupBugs' gh is ${typeof gh}; pass the gh runner`);
  try {
    await sweepMergeBlockedBugs({ gh, root, errOut });
  } catch (e) {
    errOut.write(`AFK queue: the startup merge-blocked sweep failed (${e?.message ?? e}) — it retries pre-pick; the invocation continues.\n`);
  }
}

export function cleanStartupStrand({ startState, errOut }) {
  assert(typeof startState?.stranded === "boolean", `cleanStartupStrand' startState.stranded is ${typeof startState?.stranded}; stagingStranded reads it off the branch, and it is what decides whether a session runs at all`);
  assert(errOut && typeof errOut.write === "function", `cleanStartupStrand' errOut is ${typeof errOut}; pass the run's stderr writer`);
  if (startState.stranded) return false;
  if (startState.stale && startState.cleaned) {
    errOut.write(`AFK queue: a stale staging branch (already merged into main) was removed — \`${STAGING_BRANCH}\` is fully on main.\n`);
  }
  return true;
}

export async function startupBoundarySync({ syncArgs, state, errOut }) {
  assert(syncArgs && typeof syncArgs === "object", `startupBoundarySync' syncArgs is ${typeof syncArgs}; the run builds it from the night's turn`);
  let startup = null;
  try {
    startup = await endOfRunSync({ ...syncArgs, deleteOnSuccess: true });
  } catch (e) {
    errOut.write(`AFK queue: the startup boundary sync crashed (${e?.message ?? e}) — treating it as a refusal; the exit hook files the merge-blocked bug.\n`);
    state.lastRefusal = crashRefusal(`startup sync crashed: ${e?.message ?? e}`);
  }
  assert(startup === null || typeof startup === "object", `startupBoundarySync' startup is ${typeof startup}; endOfRunSync returns the sync's outcome record, and a crash leaves this null so the caller reads no outcome at all`);
  return startup;
}

export function skippedForDirtyHost({ startup, syncArgs, errOut }) {
  assert(startup === null || typeof startup === "object", `skippedForDirtyHost' startup is ${typeof startup}; endOfRunSync returns the sync's own outcome record`);
  assert(syncArgs === null || typeof syncArgs === "object", `skippedForDirtyHost' syncArgs is ${typeof syncArgs}; absorbStartupOutcome hands it the run's sync arguments or null`);
  if (startup?.outcome !== "refused" || startup.kind !== "preflight" || !syncArgs?.gateStaging) return false;
  errOut.write(`AFK queue: the host tree is dirty at startup, so the land of ${STAGING_BRANCH} is skipped — the night keeps building on staging and the end-of-run landing retries.\n`);
  return true;
}

function stopOnHostOnly({ kind, state, summary, errOut }) {
  assert(kind === undefined || kind === null || typeof kind === "string", `stopOnHostOnly' kind is ${typeof kind}; refusalKind resolves it to the sync's own word for the refusal`);
  assert(Number.isInteger(summary?.failed), `stopOnHostOnly' summary.failed is ${JSON.stringify(summary?.failed)}; the night report prints that tally and this is what counts the stop`);
  if (!hostOnlyRefusal(kind)) return false;
  summary.failed++;
  state.startupStop = {
    stopReason: `sync refused (${kind}) at startup — the host cannot land, so no session is spent`,
    exitCode: 1,
  };
  errOut.write(
    `AFK queue: ${STAGING_BRANCH} is stranded and the boundary's own sync refused (${kind}) — that refusal is not something a session can repair, so the invocation stops here rather than spending one and re-running the whole-tree gate.\n`,
  );
  return true;
}

function landedAtStartup({ state, summary, errOut }) {
  assert(Number.isInteger(summary?.landed), `landedAtStartup' summary.landed is ${JSON.stringify(summary?.landed)}; summaryLine prints it as the night's landed count`);
  assert(errOut && typeof errOut.write === "function", `landedAtStartup' errOut is ${typeof errOut}; the run writes this line to tell the operator no absorb session ran`);
  summary.landed++;
  state.strand = null;
  errOut.write("AFK queue: the stranded commits landed via the boundary's own sync (fast-forward or gated reconcile merge) — no absorb session needed.\n");
}

function absorbRefusal({ startup, state, summary, errOut }) {
  assert(state && typeof state.pendingAbsorb === "boolean", `absorbRefusal' state.pendingAbsorb is ${typeof state?.pendingAbsorb}; loopState builds it as a boolean and this is what schedules the absorb session`);
  assert(typeof refusalKind(startup) === "string", `absorbRefusal resolved the refusal kind ${JSON.stringify(refusalKind(startup))}; it names the sync's refusal in the line the operator reads and in stopOnHostOnly's decision`);
  if (startup?.outcome === "refused") state.lastRefusal = { kind: refusalKind(startup), detail: startup.detail ?? startup.kind };
  const kind = refusalKind(state.lastRefusal);
  if (stopOnHostOnly({ kind, state, summary, errOut })) return;
  state.pendingAbsorb = true;
  errOut.write(
    `AFK queue: ${STAGING_BRANCH} is stranded and the boundary's own sync refused (${kind}) — the first session absorbs main into the staging branch (merge or rebase) before any pick.\n`,
  );
}

export function absorbStartupOutcome({ startup, state, summary, errOut, syncArgs = null }) {
  assert(startup === null || typeof startup === "object", `absorbStartupOutcome' startup is ${typeof startup}; startupBoundarySync returns the sync's outcome or null when it crashed`);
  assert(summary && Number.isInteger(summary.landed) && Number.isInteger(summary.failed), `absorbStartupOutcome' summary is ${JSON.stringify(summary?.landed)}/${JSON.stringify(summary?.failed)}; the night's tally is what the report prints`);
  if (startup?.outcome === "synced") return landedAtStartup({ state, summary, errOut });
  if (skippedForDirtyHost({ startup, syncArgs, errOut })) return;
  if (startup?.outcome === "refused" || startup === null) absorbRefusal({ startup, state, summary, errOut });
}

export async function startupReconcile({ gh, root, syncArgs, state, summary, errOut }) {
  assert(typeof root === "string" && root !== "", `startupReconcile' root is ${JSON.stringify(root)}; the strand check runs git against it`);
  assert(typeof gh === "function", `startupReconcile' gh is ${typeof gh}; pass the gh runner`);
  await sweepStartupBugs({ gh, root, errOut });
  const startState = stagingStranded(root);
  if (cleanStartupStrand({ startState, errOut })) return;
  seedStartupStrand({ root, state });
  const startup = await startupBoundarySync({ syncArgs, state, errOut });
  absorbStartupOutcome({ startup, state, summary, errOut, syncArgs });
}
