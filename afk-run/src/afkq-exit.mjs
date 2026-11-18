import { rmSync } from "node:fs";
import { join } from "node:path";
import { STOP_FILE } from "./afkq-constants.mjs";
import { endOfRunSync } from "./afksync.mjs";
import { stagingAhead } from "./afkgit.mjs";
import { fileOrUpdateMergeBlockedBug } from "./afkmergebug.mjs";
import { runEpilogue } from "./afkepilogue.mjs";
import { writeNightReport } from "./afkq-nightreport.mjs";
import { phasesPiece, summaryLine } from "./afkq-summary.mjs";
import { sweepMergeBlockedBugs } from "./afkq-sweep.mjs";

export async function strandedBugPiece({ gh, root, state, errOut, count }) {
  const filed = await fileOrUpdateMergeBlockedBug({
    gh,
    root,
    kind: state.lastRefusal?.kind ?? "unknown",
    detail: state.lastRefusal?.detail ?? "(no refusal captured this invocation — the strand predates it)",
    rejected: state.lastRefusal?.rejected ?? null,
    watchdog: state.lastRefusal?.watchdog ?? state.lastWatchdog,
    repairFailures: state.repairFailures,
    errOut,
  }).catch((e) => {
    errOut.write(`AFK queue: filing the merge-blocked bug failed — ${e?.message ?? e}; the refusal record and the guide remain the floor; filing retries on the next invocation while the commits stay stranded.\n`);
    return null;
  });
  return ` · stranded ${count} · bug ${filed?.number ? `#${filed.number} ${filed.status}` : "blocked"}`;
}

export async function sweepExitBugs({ gh, root, errOut }) {
  try {
    await sweepMergeBlockedBugs({ gh, root, errOut });
  } catch (e) {
    errOut.write(`AFK queue: the exit merge-blocked sweep failed (${e?.message ?? e}) — it retries at the next startup.\n`);
  }
}

export async function endLanding({ syncArgs, state, errOut }) {
  if (!syncArgs?.gateStaging) return;
  try {
    const sync = await endOfRunSync({ ...syncArgs, deleteOnSuccess: true });
    if (sync?.outcome === "refused") state.lastRefusal = { kind: sync.kind ?? "unknown", detail: sync.detail ?? sync.kind };
  } catch (e) {
    errOut.write(`AFK queue: the end-of-run landing crashed (${e?.message ?? e}) — treating it as a refusal; afk/staging is untouched.\n`);
    state.lastRefusal = { kind: "unknown", detail: `end landing crashed: ${e?.message ?? e}` };
  }
}

export function consumeStopFile({ root, stopKind, errOut }) {
  if (stopKind !== "stopfile") return;
  try {
    rmSync(join(root, STOP_FILE), { force: true });
  } catch (e) {
    errOut.write(`AFK queue: removing ${STOP_FILE} failed (${e?.message ?? e}) — remove it by hand before the next launch.\n`);
  }
}

export async function exitFunnel({ stopReason, exitCode, stopKind = null, gh, root, state, summary, out, errOut, night, now, syncArgs = null }) {
  await endLanding({ syncArgs, state, errOut });
  const st = stagingAhead(root);
  const stranded = Boolean(st.exists && st.count > 0);
  const piece = stranded ? await strandedBugPiece({ gh, root, state, errOut, count: st.count }) : "";
  await sweepExitBugs({ gh, root, errOut });
  writeNightReport({ root, night, stopReason, summary, strandCount: stranded ? st.count : 0, refusalKind: state.lastRefusal?.kind ?? null, now, errOut });
  out.write(summaryLine(summary, stopReason, piece, stopKind ? phasesPiece(night) : "") + "\n");
  consumeStopFile({ root, stopKind, errOut });
  return { exitCode: await runEpilogue({ gh, root, refusal: stranded ? state.lastRefusal : null, exitCode, out, errOut }), summary, stopReason };
}
