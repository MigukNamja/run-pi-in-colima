import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { flushOpen, removeExitFlush } from "./afkq-banner.mjs";
import { STOP_FILE } from "./afkq-constants.mjs";
import { exitLanding } from "./afkq-exitlanding.mjs";
import { stagingAhead } from "../afkgit.mjs";
import { fileOrUpdateMergeBlockedBug } from "../afkmergebug.mjs";
import { runEpilogue } from "../afkepilogue.mjs";
import { writeNightReport } from "./afkq-nightreport.mjs";
import { crashRefusal, phasesPiece, refusalKind, summaryLine } from "./afkq-summary.mjs";
import { sweepMergeBlockedBugs } from "./afkq-sweep.mjs";

export async function strandedBugPiece({ gh, root, state, errOut, count }) {
  assert(Number.isSafeInteger(count) && count > 0, `strandedBugPiece writes the strand banner for ${JSON.stringify(count)} commits still sitting on the staging branch, and the funnel only reaches it once that count is a positive whole number — a zero or a fraction would print a strand beside a merge-blocked bug that was filed for it`);
  assert(typeof gh === "function", `strandedBugPiece files or updates the merge-blocked bug through the gh it was handed, which arrived as ${typeof gh}; with no tracker call the strand would be reported as filed when no bug exists`);
  const filed = await fileOrUpdateMergeBlockedBug({
    gh,
    root,
    kind: refusalKind(state.lastRefusal),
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
  assert(typeof root === "string" && root.length > 0, `the exit sweep decides which merge-blocked bugs have landed by reading the staging branch's commits under ${JSON.stringify(root)}, and a blank repo path would leave every open bug looking still stranded`);
  assert(typeof errOut?.write === "function", `the exit sweep reports a sweep that failed by writing to errOut, so the human knows it retries at the next startup, and errOut arrived as ${typeof errOut}`);
  try {
    await sweepMergeBlockedBugs({ gh, root, errOut });
  } catch (e) {
    errOut.write(`AFK queue: the exit merge-blocked sweep failed (${e?.message ?? e}) — it retries at the next startup.\n`);
  }
}

export async function endLanding({ syncArgs, state, errOut, runAbsorb = null, ...inject }) {
  assert(typeof state === "object" && state !== null, `endLanding writes a landing crash onto state.lastRefusal, which the queue reads to build the ready-for-human handoff, and state arrived as ${typeof state} rather than the loop's state object`);
  assert(runAbsorb === null || typeof runAbsorb === "function", `endLanding spends an exit absorb session by calling the runAbsorb it was handed, which arrived as ${typeof runAbsorb}; the landing either gets the session runner or nothing at all, never a value in between`);
  if (!syncArgs?.gateStaging) return;
  try {
    await exitLanding({ syncArgs, state, errOut, runAbsorb, ...inject });
  } catch (e) {
    errOut.write(`AFK queue: the end-of-run landing crashed (${e?.message ?? e}) — treating it as a refusal; afk/staging is untouched.\n`);
    state.lastRefusal = crashRefusal(`end landing crashed: ${e?.message ?? e}`);
  }
}

export function consumeStopFile({ root, errOut }) {
  assert(typeof root === "string", `consumeStopFile removes the stop file that the next launch refuses to start on, and it was handed ${JSON.stringify(root)}, which is the checkout this run stopped in`);
  assert(root.length > 0, `consumeStopFile was handed a blank repository directory, and a blank path joins to a stop file relative to wherever the run was launched, so a stop file this run never wrote would be removed and this run's would survive`);
  try {
    rmSync(join(root, STOP_FILE), { force: true });
  } catch (e) {
    errOut.write(`AFK queue: removing ${STOP_FILE} failed (${e?.message ?? e}) — remove it by hand before the next launch.\n`);
  }
}

export async function exitFunnel({ stopReason, exitCode, stopKind = null, gh, root, state, summary, out, errOut, night, now, syncArgs = null, runAbsorb = null }) {
  assert(Number.isInteger(exitCode), `exitFunnel hands ${JSON.stringify(exitCode)} back as the invocation's exit status and the launcher exits with it, so a code that is not a whole number is no status a shell can read`);
  assert(typeof summary === "object" && summary !== null, `exitFunnel prints the night's tally off summary and writes the same tally into the night report, and summary arrived as ${typeof summary}`);
  await endLanding({ syncArgs, state, errOut, runAbsorb });
  flushOpen({ state, errOut, stopReason });
  removeExitFlush(state);
  const st = stagingAhead(root);
  const stranded = Boolean(st.exists && st.count > 0);
  const piece = stranded ? await strandedBugPiece({ gh, root, state, errOut, count: st.count }) : "";
  await sweepExitBugs({ gh, root, errOut });
  writeNightReport({ root, night, stopReason, summary, strandCount: stranded ? st.count : 0, refusalKind: state.lastRefusal?.kind ?? null, now, errOut });
  out.write(summaryLine(summary, stopReason, piece, stopKind ? phasesPiece(night) : "") + "\n");
  consumeStopFile({ root, errOut });
  return { exitCode: await runEpilogue({ gh, root, refusal: stranded ? state.lastRefusal : null, exitCode, out, errOut }), summary, stopReason };
}
