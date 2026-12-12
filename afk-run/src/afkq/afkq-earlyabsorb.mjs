import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { STAGING_BRANCH } from "../afksync.mjs";
import { gitOut } from "../afkgit.mjs";
import { counters } from "./afkq-summary.mjs";
import { humanOnlyConflict } from "./afkq-exitlanding.mjs";

export const EARLY_ABSORB_SESSIONS = 1;

export function mainMoved(root) {
  assert(typeof root === "string" && root.length > 0, `mainMoved compares HEAD against ${STAGING_BRANCH} under the repo root ${JSON.stringify(root)}`);
  const tip = gitOut(["rev-parse", "--verify", "--quiet", "HEAD"], root);
  const staging = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!tip || !staging) return null;
  const base = gitOut(["merge-base", "HEAD", STAGING_BRANCH], root);
  if (!base || base === tip || base === staging) return null;
  const count = Number.parseInt(gitOut(["rev-list", "--count", `${base}..${tip}`], root) ?? "0", 10) || 0;
  assert(count >= 0, `mainMoved counted ${count} commit(s) of main's own work since ${STAGING_BRANCH} forked, and a count below zero is one git's rev-list never gave`);
  return count > 0 ? { count, base, tip } : null;
}

function mergeBlocker(root) {
  assert(typeof root === "string" && root.length > 0, `the early absorb's merge pre-check runs git in ${JSON.stringify(root)}`);
  const mt = spawnSync("git", ["merge-tree", "--write-tree", "--name-only", "HEAD", STAGING_BRANCH], { cwd: root, encoding: "utf8" });
  const blocker = mt.status === 0 ? null : mt.status === 1 ? humanOnlyConflict(root) : "the merge pre-check could not run (fail closed)";
  assert(blocker === null || typeof blocker === "string", `the early absorb's blocker for ${STAGING_BRANCH} is ${JSON.stringify(blocker)}; a blocker is a sentence the console prints, or nothing`);
  return blocker;
}

export function earlyAbsorbAction({ state, root, errOut, moved = mainMoved, blocker = mergeBlocker }) {
  assert(typeof moved === "function" && typeof blocker === "function", `the early absorb asks the tree whether main moved and whether the merge is blocked, and was handed ${typeof moved} and ${typeof blocker}`);
  if (state.earlyAbsorbUsed || state.consecutiveRefusals > 0) return null;
  const move = moved(root);
  if (!move) return null;
  assert(Number.isInteger(move.count) && move.count > 0, `the early absorb is spending one of its ${EARLY_ABSORB_SESSIONS} session on ${JSON.stringify(move.count)} commit(s) of main's work, and it spends one only where main actually moved`);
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

export function earlyAbsorbSnapshot(state, summary, root = null) {
  assert(root === null || typeof root === "string", `the early absorb snapshots ${STAGING_BRANCH}'s tip under ${JSON.stringify(root)}, and a snapshot taken with no root records no tip to roll back to`);
  const stagingTip = root ? gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root) : null;
  assert(Number.isInteger(summary?.failed), `the early absorb rolls the queue back when the failure count moves off ${JSON.stringify(summary?.failed)}, and the run counts failures in whole numbers`);
  return { failed: summary.failed, root, stagingTip, fields: counters(state) };
}

function restoreStaging({ root, stagingTip }) {
  assert(root === null || typeof root === "string", `the early absorb puts ${STAGING_BRANCH} back where the session found it, under ${JSON.stringify(root)}`);
  assert(stagingTip === null || typeof stagingTip === "string", `the early absorb's rollback ref is ${JSON.stringify(stagingTip)}; the snapshot carries the tip it read with rev-parse, or nothing where it had no root`);
  if (!root || !stagingTip) return false;
  const now = gitOut(["rev-parse", "--verify", "--quiet", STAGING_BRANCH], root);
  if (!now || now === stagingTip) return false;
  if ((gitOut(["worktree", "list", "--porcelain"], root) ?? "").includes(`branch refs/heads/${STAGING_BRANCH}`)) return false;
  return gitOut(["update-ref", `refs/heads/${STAGING_BRANCH}`, stagingTip, now], root) !== null;
}

export function settleEarlyAbsorb({ outcome, snapshot, state, summary, errOut }) {
  assert(typeof outcome === "object" && outcome !== null, `settleEarlyAbsorb answers the loop with the outcome the session ended on, which arrived as ${typeof outcome}`);
  assert(typeof snapshot?.fields === "object" && snapshot.fields !== null, `settleEarlyAbsorb puts the counters it snapshotted (${JSON.stringify(Object.keys(snapshot?.fields ?? {}))}) back on the queue's state, and the snapshot carries none of them`);
  if (outcome.next !== "stop" && summary.failed === snapshot.failed) return outcome;
  summary.failed = snapshot.failed;
  Object.assign(state, snapshot.fields);
  const restored = restoreStaging(snapshot);
  errOut.write(`AFK queue: the early absorb did not land (${state.lastRefusal?.kind ?? "unknown"}) — ${restored ? `${STAGING_BRANCH} is back at ${snapshot.stagingTip.slice(0, 12)}` : `${STAGING_BRANCH} is left as the session left it`}; the queue continues and the exit landing retries.\n`);
  return { next: "continue" };
}
