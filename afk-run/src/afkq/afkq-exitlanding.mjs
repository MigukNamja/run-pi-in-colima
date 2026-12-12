import assert from "node:assert";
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

const TIP_CHARS = 12;

function attemptLine(n, attempts, tip) {
  assert(Number.isInteger(n) && n >= 1 && n <= attempts, `attempt ${n} of ${attempts}: the counter runs from 1 to the bound, never past it`);
  assert(typeof tip === "string" && tip.length > 0, `attempt ${n} of ${attempts} announces the main tip ${JSON.stringify(tip)}; a tip is a sha or "unknown"`);
  return `AFK exit landing: attempt ${n} of ${attempts} against main ${tip.slice(0, TIP_CHARS)} — fast-forward, gated rebase, gated reconcile.\n`;
}

function hostTip(root) {
  assert(typeof root === "string", `the host tip is read under a repo root path, got ${JSON.stringify(root)}`);
  const tip = gitOut(["rev-parse", "--verify", "--quiet", "HEAD"], root) || "unknown";
  assert(tip.length > 0, `${root} answered ${JSON.stringify(tip)} for HEAD; a tip is a sha or the word "unknown"`);
  return tip;
}

function declaredPaths(root) {
  assert(typeof root === "string", `the declared human-only set is read under a repo root path, got ${JSON.stringify(root)}`);
  let paths = null;
  try {
    const set = JSON.parse(readFileSync(join(root, SET_REL), "utf8"));
    paths = (set.paths ?? []).map((p) => p.path).filter(Boolean);
  } catch {
    return null;
  }
  assert(Array.isArray(paths), `the declared human-only set carries its paths as an array, got ${typeof paths}`);
  assert(paths.every((p) => typeof p === "string"), `${root}/${SET_REL} declared ${JSON.stringify(paths)}; every declared path is a path string`);
  return paths;
}

function conflictedPaths(root) {
  assert(typeof root === "string", `the conflict set is computed under a repo root path, got ${JSON.stringify(root)}`);
  const mt = spawnSync("git", ["merge-tree", "--write-tree", "--name-only", "HEAD", STAGING_BRANCH], { cwd: root, encoding: "utf8" });
  if (mt.status !== 1) return null;
  const lines = (mt.stdout ?? "").split("\n");
  const blank = lines.indexOf("");
  const paths = lines.slice(1, blank === -1 ? lines.length : blank).filter(Boolean);
  assert(Array.isArray(paths), `the conflicted merge-tree under ${root} listed its paths as ${typeof paths}`);
  assert(paths.every((p) => typeof p === "string"), `the conflicted merge-tree under ${root} listed ${JSON.stringify(paths)}; every entry is a path`);
  return paths.length > 0 ? paths : null;
}

export function humanOnlyConflict(root) {
  assert(typeof root === "string", `the human-only conflict guard reads a repo root path, got ${JSON.stringify(root)}`);
  const declared = declaredPaths(root);
  if (declared === null) return "the human-only path set is unreadable (fail closed)";
  const conflicted = conflictedPaths(root);
  if (conflicted === null) return "the conflicted paths cannot be computed (fail closed)";
  const hit = conflicted.filter((c) => declared.some((d) => c === d || c.startsWith(d.endsWith("/") ? d : `${d}/`)));
  assert(hit.length <= conflicted.length, `${hit.length} of the ${conflicted.length} conflicted paths under ${root} touch the declared human-only set`);
  return hit.length > 0 ? `the conflict touches human-only paths (${hit.join(", ")}) — no session resolves those` : null;
}

function refusalDetail({ rungs, tips, final }) {
  assert(Array.isArray(rungs) && Array.isArray(tips), `the refusal detail walks ${typeof rungs} of rungs over ${typeof tips} of tips; pass the two lists the landing collected`);
  assert(typeof final === "object" && final !== null, `the refusal detail names the last refusal, which arrived as ${JSON.stringify(final)}; pass the refusal the landing ended on, never nothing`);
  const detail = [
    `exit landing walked ${rungs.length} rung${rungs.length === 1 ? "" : "s"}; main tips seen: ${tips.join(" → ")}.`,
    ...rungs.map((r, i) => `${i + 1}. ${r}`),
    `last refusal: ${final.detail ?? final.kind}`,
  ].join("\n");
  return detail;
}

function decide({ sync, tips, tip, absorbs, runAbsorb, guard }) {
  assert(Array.isArray(tips), `the tip ${tip} is weighed against a main-tip history, which is ${typeof tips}, never something else`);
  assert(tips.length > 0, `the main-tip history is empty; decide weighs the tip ${tip} against at least the tip the landing started from`);
  assert(Number.isInteger(absorbs) && absorbs >= 0, `${absorbs} absorb sessions are spent; the count is a whole number, at least none`);
  if (sync.kind !== "non-ff") return { stop: `stopped: a ${sync.kind ?? "unknown"} refusal is not a main-moved conflict, so no absorb session is routed` };
  if (tip !== tips[tips.length - 1]) return { retry: true };
  const blocked = guard();
  if (blocked) return { stop: `absorb session skipped: ${blocked}` };
  if (typeof runAbsorb !== "function") return { stop: "absorb session skipped: no session runner is available at exit" };
  if (absorbs >= EXIT_ABSORB_SESSIONS) return { stop: `absorb session exhausted: ${absorbs} of ${EXIT_ABSORB_SESSIONS} spent, main tip ${tip.slice(0, TIP_CHARS)} still refuses` };
  return { absorb: true };
}

async function absorbOnce({ runAbsorb, rungs, errOut, n }) {
  assert(Number.isInteger(n) && n >= 1, `absorb session ${n} of ${EXIT_ABSORB_SESSIONS}: the count starts at 1 and counts up`);
  assert(typeof runAbsorb === "function" && Array.isArray(rungs), `absorb session ${n} runs ${typeof runAbsorb} and records itself as ${typeof rungs}`);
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
  assert(Array.isArray(tips) && Array.isArray(rungs), `a landing step is applied over ${typeof tips} of tips and ${typeof rungs} of rungs`);
  assert(typeof step === "object" && step !== null, `the landing step ${JSON.stringify(step)} is a verdict object decide returned`);
  if (step.stop) {
    rungs.push(step.stop);
    return true;
  }
  if (step.retry) {
    tips.push(tip);
    errOut.write(`AFK exit landing: main moved to ${tip.slice(0, TIP_CHARS)} during the attempt — trying again with the new tip.\n`);
    return false;
  }
  const ran = await absorbOnce({ runAbsorb, rungs, errOut, n: absorbs });
  const after = tipOf(root);
  if (after !== tips[tips.length - 1]) tips.push(after);
  return !ran;
}

function budgetGate({ ended, now, deadline, budgetMs, rungs }) {
  assert(Number.isFinite(budgetMs) && budgetMs > 0, `the exit landing runs under a ${budgetMs}ms budget, a positive span of milliseconds`);
  assert(Number.isFinite(deadline), `the budget gate compares the clock against a deadline of ${deadline}, a finite instant`);
  if (ended || now() <= deadline) return ended;
  rungs.push(`wall-clock budget of ${Math.round(budgetMs / 60000)} min spent`);
  return true;
}

export async function exitLanding({ syncArgs, state, errOut, runAbsorb, ...inject }) {
  const { attempts, budgetMs, now, land, tipOf, conflictGuard } = { ...REAL, land: (args) => endOfRunSync(args), ...inject };
  assert(Number.isInteger(attempts), `the exit landing tries ${attempts} times, a whole number of attempts`);
  assert(typeof state === "object", `the exit landing records its refusal on ${JSON.stringify(state)}, a state object`);
  const root = syncArgs.repoRoot;
  const rungs = [];
  const tips = [tipOf(root)];
  let absorbs = 0;
  let last = null;
  let ended = false;
  const deadline = now() + budgetMs;
  for (let n = 1; n <= attempts && !ended; n++) {
    errOut.write(attemptLine(n, attempts, tips[tips.length - 1]));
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
