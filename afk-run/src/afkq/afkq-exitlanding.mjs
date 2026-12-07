import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { endOfRunSync, STAGING_BRANCH } from "../afksync.mjs";
import { gitOut } from "../afkgit.mjs";
import { SET_REL } from "../humanonlymounts.mjs";
import { refusalKind } from "./afkq-summary.mjs";

export const EXIT_LANDING_ATTEMPTS = 3;

export const EXIT_ABSORB_SESSIONS = 1;

export const EXIT_LANDING_BUDGET_MS = 90 * 60 * 1000;

function hostTip(root) {
  return gitOut(["rev-parse", "--verify", "--quiet", "HEAD"], root) || "unknown";
}

function declaredPaths(root) {
  try {
    const set = JSON.parse(readFileSync(join(root, SET_REL), "utf8"));
    return (set.paths ?? []).map((p) => p.path).filter(Boolean);
  } catch {
    return null;
  }
}

function conflictedPaths(root) {
  const mt = spawnSync("git", ["merge-tree", "--write-tree", "--name-only", "HEAD", STAGING_BRANCH], { cwd: root, encoding: "utf8" });
  if (mt.status !== 1) return null;
  const lines = (mt.stdout ?? "").split("\n");
  const blank = lines.indexOf("");
  const paths = lines.slice(1, blank === -1 ? lines.length : blank).filter(Boolean);
  return paths.length > 0 ? paths : null;
}

export function humanOnlyConflict(root) {
  const declared = declaredPaths(root);
  if (declared === null) return "the human-only path set is unreadable (fail closed)";
  const conflicted = conflictedPaths(root);
  if (conflicted === null) return "the conflicted paths cannot be computed (fail closed)";
  const hit = conflicted.filter((c) => declared.some((d) => c === d || c.startsWith(d.endsWith("/") ? d : `${d}/`)));
  return hit.length > 0 ? `the conflict touches human-only paths (${hit.join(", ")}) — no session resolves those` : null;
}

function refusalDetail({ rungs, tips, final }) {
  return [
    `exit landing walked ${rungs.length} rung${rungs.length === 1 ? "" : "s"}; main tips seen: ${tips.join(" → ")}.`,
    ...rungs.map((r, i) => `${i + 1}. ${r}`),
    `last refusal: ${final.detail ?? final.kind}`,
  ].join("\n");
}

function decide({ sync, tips, tip, absorbs, runAbsorb, guard }) {
  if (sync.kind !== "non-ff") return { stop: `stopped: a ${sync.kind ?? "unknown"} refusal is not a main-moved conflict, so no absorb session is routed` };
  if (tip !== tips[tips.length - 1]) return { retry: true };
  const blocked = guard();
  if (blocked) return { stop: `absorb session skipped: ${blocked}` };
  if (typeof runAbsorb !== "function") return { stop: "absorb session skipped: no session runner is available at exit" };
  if (absorbs >= EXIT_ABSORB_SESSIONS) return { stop: `absorb session exhausted: ${absorbs} of ${EXIT_ABSORB_SESSIONS} spent, main tip ${tip.slice(0, 12)} still refuses` };
  return { absorb: true };
}

async function absorbOnce({ runAbsorb, rungs, errOut, n }) {
  errOut.write(`AFK exit landing: absorb session ${n} of ${EXIT_ABSORB_SESSIONS} — merging main into ${STAGING_BRANCH}, then re-gating and landing ff-only.\n`);
  try {
    await runAbsorb();
    rungs.push(`absorb session ${n} ran`);
    return true;
  } catch (e) {
    rungs.push(`absorb session ${n} failed: ${e?.message ?? e}`);
    return false;
  }
}

const REAL = { attempts: EXIT_LANDING_ATTEMPTS, budgetMs: EXIT_LANDING_BUDGET_MS, now: Date.now, tipOf: hostTip, conflictGuard: humanOnlyConflict };

async function applyStep({ step, tip, tips, rungs, errOut, runAbsorb, absorbs, tipOf, root }) {
  if (step.stop) {
    rungs.push(step.stop);
    return true;
  }
  if (step.retry) {
    tips.push(tip);
    errOut.write(`AFK exit landing: main moved to ${tip.slice(0, 12)} during the attempt — trying again with the new tip.\n`);
    return false;
  }
  const ran = await absorbOnce({ runAbsorb, rungs, errOut, n: absorbs });
  const after = tipOf(root);
  if (after !== tips[tips.length - 1]) tips.push(after);
  return !ran;
}

function budgetGate({ ended, now, deadline, budgetMs, rungs }) {
  if (ended || now() <= deadline) return ended;
  rungs.push(`wall-clock budget of ${Math.round(budgetMs / 60000)} min spent`);
  return true;
}

export async function exitLanding({ syncArgs, state, errOut, runAbsorb, ...inject }) {
  const { attempts, budgetMs, now, land, tipOf, conflictGuard } = { ...REAL, land: (args) => endOfRunSync(args), ...inject };
  const root = syncArgs.repoRoot;
  const rungs = [];
  const tips = [tipOf(root)];
  let absorbs = 0;
  let last = null;
  let ended = false;
  const deadline = now() + budgetMs;
  for (let n = 1; n <= attempts && !ended; n++) {
    errOut.write(`AFK exit landing: attempt ${n} of ${attempts} against main ${tips[tips.length - 1].slice(0, 12)} — fast-forward, gated rebase, gated reconcile.\n`);
    const sync = await land({ ...syncArgs, deleteOnSuccess: true });
    if (sync?.outcome !== "refused") return sync;
    last = sync;
    rungs.push(`attempt ${n}: fast-forward, gated rebase and gated reconcile refused (${sync.kind ?? "unknown"}: ${sync.detail ?? sync.kind})`);
    const tip = tipOf(root);
    const step = decide({ sync, tips, tip, absorbs, runAbsorb, guard: () => conflictGuard(root) });
    if (step.absorb) absorbs++;
    ended = await applyStep({ step, tip, tips, rungs, errOut, runAbsorb, absorbs, tipOf, root });
    ended = budgetGate({ ended, now, deadline, budgetMs, rungs });
  }
  if (!ended) rungs.push("attempt bound reached");
  state.lastRefusal = { kind: refusalKind(last), detail: refusalDetail({ rungs, tips, final: last }) };
  return last;
}
