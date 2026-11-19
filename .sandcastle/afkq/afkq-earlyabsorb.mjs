import { spawnSync } from "node:child_process";
import { STAGING_BRANCH } from "../afksync.mjs";
import { gitOut } from "../afkgit.mjs";
import { humanOnlyConflict } from "./afkq-exitlanding.mjs";

export const EARLY_ABSORB_SESSIONS = 1;

export function mainMoved(root) {
  const tip = gitOut(["rev-parse", "--verify", "--quiet", "HEAD"], root);
  const staging = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!tip || !staging) return null;
  const base = gitOut(["merge-base", "HEAD", STAGING_BRANCH], root);
  if (!base || base === tip || base === staging) return null;
  const count = Number.parseInt(gitOut(["rev-list", "--count", `${base}..${tip}`], root) ?? "0", 10) || 0;
  return count > 0 ? { count, base, tip } : null;
}

function mergeBlocker(root) {
  const mt = spawnSync("git", ["merge-tree", "--write-tree", "--name-only", "HEAD", STAGING_BRANCH], { cwd: root, encoding: "utf8" });
  if (mt.status === 0) return null;
  if (mt.status === 1) return humanOnlyConflict(root);
  return "the merge pre-check could not run (fail closed)";
}

export function earlyAbsorbAction({ state, root, errOut, moved = mainMoved, blocker = mergeBlocker }) {
  if (state.earlyAbsorbUsed || state.consecutiveRefusals > 0) return null;
  const move = moved(root);
  if (!move) return null;
  errOut.write(`AFK queue: main moved ${move.count} commit${move.count === 1 ? "" : "s"} since ${STAGING_BRANCH} forked (merge base ${move.base.slice(0, 12)}, main now ${move.tip.slice(0, 12)}).\n`);
  state.earlyAbsorbUsed = true;
  const blocked = blocker(root);
  if (blocked) {
    errOut.write(`AFK queue: early absorb skipped — ${blocked}; the exit landing owns it.\n`);
    return null;
  }
  errOut.write(`AFK queue: early absorb ${EARLY_ABSORB_SESSIONS} of ${EARLY_ABSORB_SESSIONS} — merging main into ${STAGING_BRANCH} while the conflict is small; the boundary then gates and lands it.\n`);
  return { mode: "absorb", pick: null, repairBug: null, early: true };
}

const COUNTERS = ["consecutiveFailures", "consecutiveRefusals", "repairFailures", "refusalStopReason", "retryAttempts", "pendingAbsorb"];

export function earlyAbsorbSnapshot(state, summary, root = null) {
  const stagingTip = root ? gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root) : null;
  return { failed: summary.failed, root, stagingTip, fields: Object.fromEntries(COUNTERS.map((k) => [k, state[k]])) };
}

function restoreStaging({ root, stagingTip }) {
  if (!root || !stagingTip) return false;
  const now = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!now || now === stagingTip) return false;
  if ((gitOut(["worktree", "list", "--porcelain"], root) ?? "").includes(`branch refs/heads/${STAGING_BRANCH}`)) return false;
  return gitOut(["update-ref", `refs/heads/${STAGING_BRANCH}`, stagingTip, now], root) !== null;
}

export function settleEarlyAbsorb({ outcome, snapshot, state, summary, errOut }) {
  if (outcome.next !== "stop" && summary.failed === snapshot.failed) return outcome;
  summary.failed = snapshot.failed;
  Object.assign(state, snapshot.fields);
  const restored = restoreStaging(snapshot);
  errOut.write(`AFK queue: the early absorb did not land (${state.lastRefusal?.kind ?? "no refusal captured"}) — ${restored ? `${STAGING_BRANCH} is back at ${snapshot.stagingTip.slice(0, 12)}` : `${STAGING_BRANCH} is left as the session left it`}; the queue continues and the exit landing retries.\n`);
  return { next: "continue" };
}
