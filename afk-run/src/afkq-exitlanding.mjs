import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { endOfRunSync, STAGING_BRANCH } from "./afksync.mjs";
import { gitOut } from "./afkgit.mjs";
import { SET_REL } from "./humanonlymounts.mjs";

export const EXIT_LANDING_ATTEMPTS = 3;

export const EXIT_ABSORB_SESSIONS = 1;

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
  return lines.slice(1, blank === -1 ? lines.length : blank).filter(Boolean);
}

export function humanOnlyConflict(root) {
  const declared = declaredPaths(root);
  if (declared === null) return "the human-only path set is unreadable (fail closed)";
  const conflicted = conflictedPaths(root);
  if (conflicted === null) return null;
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

export async function exitLanding({ syncArgs, state, errOut, runAbsorb, attempts = EXIT_LANDING_ATTEMPTS, land = (args) => endOfRunSync(args), tipOf = hostTip, conflictGuard = humanOnlyConflict }) {
  const root = syncArgs.repoRoot;
  const rungs = [];
  const tips = [tipOf(root)];
  let absorbs = 0;
  let last = null;
  for (let n = 1; n <= attempts; n++) {
    errOut.write(`AFK exit landing: attempt ${n} of ${attempts} against main ${tips[tips.length - 1].slice(0, 12)} — fast-forward, gated rebase, gated reconcile.\n`);
    const sync = await land({ ...syncArgs, deleteOnSuccess: true });
    if (sync?.outcome !== "refused") return sync;
    last = sync;
    rungs.push(`attempt ${n}: fast-forward, gated rebase and gated reconcile refused (${sync.kind ?? "unknown"}: ${sync.detail ?? sync.kind})`);
    if (sync.kind !== "non-ff") {
      rungs.push(`stopped: a ${sync.kind ?? "unknown"} refusal is not a main-moved conflict, so no absorb session is routed`);
      break;
    }
    const tip = tipOf(root);
    if (tip !== tips[tips.length - 1]) {
      tips.push(tip);
      errOut.write(`AFK exit landing: main moved to ${tip.slice(0, 12)} during the attempt — trying again with the new tip.\n`);
      continue;
    }
    const blocked = conflictGuard(root);
    if (blocked) {
      rungs.push(`absorb session skipped: ${blocked}`);
      break;
    }
    if (typeof runAbsorb !== "function") {
      rungs.push("absorb session skipped: no session runner is available at exit");
      break;
    }
    if (absorbs >= EXIT_ABSORB_SESSIONS) {
      rungs.push(`absorb session exhausted: ${absorbs} of ${EXIT_ABSORB_SESSIONS} spent, main tip ${tip.slice(0, 12)} still refuses`);
      break;
    }
    absorbs++;
    errOut.write(`AFK exit landing: absorb session ${absorbs} of ${EXIT_ABSORB_SESSIONS} — merging main into ${STAGING_BRANCH}, then re-gating and landing ff-only.\n`);
    try {
      await runAbsorb();
      rungs.push(`absorb session ${absorbs} ran`);
    } catch (e) {
      rungs.push(`absorb session ${absorbs} failed: ${e?.message ?? e}`);
      break;
    }
    const after = tipOf(root);
    if (after !== tips[tips.length - 1]) tips.push(after);
    if (n === attempts) rungs.push("attempt bound reached");
  }
  if (!last) return null;
  if (!rungs.some((r) => r.startsWith("stopped") || r.startsWith("absorb session skipped") || r.includes("exhausted") || r.includes("bound"))) {
    rungs.push("attempt bound reached");
  }
  state.lastRefusal = { kind: last.kind ?? "unknown", detail: refusalDetail({ rungs, tips, final: last }) };
  return last;
}
