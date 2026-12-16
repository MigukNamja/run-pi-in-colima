import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afksyncGit, mergeTreeRun, revOf } from "./afksync-base.mjs";
import { endOfRunOptions, endOfRunSync } from "./afksync-endofrun.mjs";
import { resolveGateConfigs, runPhaseGates } from "./afksync-gates.mjs";
import { nothingToSyncResult, revCount, baseRangeHasCommits } from "./afksync-landing.mjs";
import { containerVeto } from "./afksync-containerveto.mjs";
import { reportRefused } from "./afksync-reconcile.mjs";

export const GATE_STAGING_ENV = "AFK_GATE_STAGING";

export function gateStagingFromEnv(env = process.env) {
  assert(typeof env === "object" && env !== null, `the gate's staging mode is read off ${JSON.stringify(env)}, and ${GATE_STAGING_ENV} is the only switch that opens it`);
  assert(typeof env[GATE_STAGING_ENV] === "string" || env[GATE_STAGING_ENV] === undefined, `the gate reads ${GATE_STAGING_ENV}=${JSON.stringify(env[GATE_STAGING_ENV])}, which arrives as a string or not at all`);
  return ["1", "true", "on", "yes"].includes(String(env[GATE_STAGING_ENV] ?? "").trim().toLowerCase());
}

export function conflictResult(commits, pinnedMain, detail) {
  assert(Number.isInteger(commits), `the conflict names the ${JSON.stringify(commits)} commit(s) still safe on staging`);
  assert(String(pinnedMain).length >= 7, `the conflict is pinned to main at ${JSON.stringify(pinnedMain)}, so the end landing merges onto the tree the gate judged`);
  return { outcome: "conflict", kind: null, deleted: false, commits, detail, pinnedMain };
}

export function stagedResult({ commits, pinnedMain, candidate, tree, stagingTip }) {
  assert(typeof tree === "string" && tree !== "", `the staged result records the judged tree ${JSON.stringify(tree)} and the candidate ${JSON.stringify(candidate)} materialized over it`);
  assert(String(stagingTip).length >= 7, `the staged result also names ${JSON.stringify(stagingTip)}, the staging tip the gate read and never moved`);
  return { outcome: "staged", kind: null, deleted: false, commits, detail: null, pinnedMain, candidate, tree, stagingTip };
}

export function stagingCommits({ root, branch, base, deleteOnSuccess, pinnedMain }) {
  assert(typeof branch === "string" && branch !== "", `the staging count reads ${JSON.stringify(branch)}'s commits over ${JSON.stringify(base)} against the pinned main`);
  if (afksyncGit(["rev-parse", "--verify", "--quiet", branch], root).status !== 0) return null;
  if (!deleteOnSuccess && !baseRangeHasCommits({ root, base, branch })) return null;
  const count = revCount(root, `${pinnedMain}..${branch}`);
  assert(count === null || Number.isInteger(count), `the staging branch holds ${JSON.stringify(count)} commit(s) over the pinned main, and a count that is not a number is not a landing`);
  return count;
}

export function plumbingRefusal(repair, r) {
  assert(typeof repair === "string" && repair !== "", `the plumbing refusal says "${repair?.slice(0, 60)}" and carries git's own output beneath it`);
  assert(typeof r.stderr === "string", `the plumbing refusal carries git's real output (${JSON.stringify(r.stderr?.slice(0, 60))}), never a summary written in its place`);
  return { kind: "plumbing", repair, mergeErr: r.stderr, detail: r.stderr.trim() };
}

export function mergeTreeOf({ root, pinnedMain, branch, mainBranch }) {
  assert(String(pinnedMain).length >= 7, `the read-only merge pre-check runs ${branch} against ${JSON.stringify(mainBranch)} pinned at ${JSON.stringify(String(pinnedMain).slice(0, 12))}`);
  assert(typeof mainBranch === "string" && mainBranch.length > 0, `the staging pre-check merges ${branch} onto ${JSON.stringify(mainBranch)} and names it in the conflict and refusal the operator reads, and a blank main branch would send the operator to re-run the merge against nothing`);
  const mt = mergeTreeRun({ root, base: pinnedMain, branch });
  if (mt.status === 1) return { conflict: (mt.stdout || mt.stderr).trim() || "merge-tree conflict" };
  if (mt.status === 0 && mt.tree) return { tree: mt.tree };
  return { refusal: plumbingRefusal(`the read-only merge pre-check (git merge-tree) of ${branch} against ${mainBranch}@${pinnedMain.slice(0, 12)} failed — git's real output below; nothing was gated (fail closed).`, mt) };
}

export function candidateOf({ root, pinnedMain, branch, mainBranch }) {
  assert(typeof branch === "string" && branch !== "", `the staging candidate merges ${JSON.stringify(branch)} onto ${JSON.stringify(mainBranch)} without naming either branch`);
  const merged = mergeTreeOf({ root, pinnedMain, branch, mainBranch });
  if (!merged.tree) return merged;
  const commit = afksyncGit(["commit-tree", merged.tree, "-p", pinnedMain, "-p", branch, "-m", `staging gate candidate: ${branch} merged onto ${mainBranch}@${pinnedMain.slice(0, 12)} (never referenced by any branch)`], root);
  const sha = (commit.stdout || "").trim();
  assert(commit.status !== 0 || sha.length >= 7, `git commit-tree answered ${JSON.stringify(sha)} for the candidate over ${JSON.stringify(mainBranch)}, and no tree is gated on a commit no branch names`);
  if (commit.status === 0 && sha) return { tree: merged.tree, candidate: sha };
  return { refusal: plumbingRefusal("materializing the staging gate candidate (git commit-tree) failed — git's real output below; nothing was gated.", commit) };
}

export async function candidatePhaseRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, out }) {
  assert(gateConfigs instanceof Map, `the pre-ff gates run over the pinned main ${JSON.stringify(pinnedMain)} with the boundary's resolved configurations`);
  assert(Number.isInteger(commits), `the pre-ff refusal is filed against the ${JSON.stringify(commits)} commit(s) the staging candidate carries`);
  const phases = await runPhaseGates({ phase: "pre-ff", gateConfigs, args: { root, branch, hostBranch, baseRef: pinnedMain }, out });
  if (!phases) return null;
  return reportRefused({ branch, hostBranch, refusal: phases.refusal, commits, out, fallbackKind: phases.gate.refusalKind });
}

export async function candidateGateRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, tree, candidate, out, landedTickets, declaredRed }) {
  assert(String(candidate).length >= 7, `the publish gates judge the staging candidate ${JSON.stringify(candidate)} built over ${JSON.stringify(pinnedMain)}`);
  assert(typeof tree === "string" && tree !== "", `the candidate's own tree ${JSON.stringify(tree)} is what the coverage gate scores against the base`);
  try {
    const gateKeys = { tip: candidate, head: pinnedMain, tree };
    const pub = await runPhaseGates({ phase: "publish", gateConfigs, args: { root, tree, branch, hostBranch, commit: candidate, landedTickets, gateKeys, treeKeyed: true }, out });
    if (pub) return reportRefused({ branch, hostBranch, refusal: pub.refusal, commits, out, fallbackKind: pub.gate.refusalKind });
    const veto = await containerVeto({ declaredRed, root, commit: candidate, out });
    return veto ? reportRefused({ branch, hostBranch, refusal: veto, commits, out }) : null;
  } catch (e) {
    return reportRefused({
      branch,
      hostBranch,
      refusal: { repair: `a gate over the staging candidate failed unexpectedly (${e?.message ?? e}) — nothing left ${branch}; the refusal stands.`, mergeErr: null, detail: String(e?.message ?? e) },
      fallbackKind: "unknown",
      commits,
      out,
    });
  }
}

export async function gateStaging(options = {}) {
  const { repoRoot, branch, base, deleteOnSuccess, landedTickets, declaredRed, out } = endOfRunOptions(options);
  const gateConfigs = resolveGateConfigs(options);
  const root = resolve(repoRoot);
  const hostBranch = options.mainBranch ?? "main";
  assert(hostBranch !== "", `the staging gate judges ${branch} against ${JSON.stringify(hostBranch)} and never against a moving ref`);
  const pinnedMain = revOf(root, `refs/heads/${hostBranch}`);
  if (!pinnedMain) {
    return reportRefused({ branch, hostBranch, refusal: { kind: "plumbing", repair: `${hostBranch} does not resolve to a commit — nothing was gated (fail closed).`, mergeErr: null, detail: `${hostBranch} unresolved` }, commits: 0, out });
  }
  const commits = stagingCommits({ root, branch, base, deleteOnSuccess, pinnedMain });
  if (commits === null || commits <= 0) return nothingToSyncResult();
  const stagingTip = revOf(root, branch);
  const built = candidateOf({ root, pinnedMain, branch, mainBranch: hostBranch });
  assert(typeof built === "object", `the gate judges a candidate built from ${hostBranch}@${String(pinnedMain).slice(0, 12)}, and the candidate carries the tree, the conflict and the refusal it found`);
  if (built.conflict) {
    out.write(`AFK gate: ${branch} conflicts with ${hostBranch}@${pinnedMain.slice(0, 12)} (merge-tree) — neither green nor red; the ticket is not parked and the end landing handles it.\n`);
    return conflictResult(commits, pinnedMain, built.conflict);
  }
  if (built.refusal) return reportRefused({ branch, hostBranch, refusal: built.refusal, commits, out });
  const refused =
    (await candidatePhaseRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, out })) ??
    (await candidateGateRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, tree: built.tree, candidate: built.candidate, out, landedTickets, declaredRed }));
  if (refused) return { ...refused, pinnedMain };
  out.write(`AFK gate: ${branch} gated green as a candidate over ${hostBranch}@${pinnedMain.slice(0, 12)} (${commits} commit${commits === 1 ? "" : "s"}); nothing reached ${hostBranch}.\n`);
  return stagedResult({ commits, pinnedMain, candidate: built.candidate, tree: built.tree, stagingTip });
}

export function sessionBoundary(options = {}) {
  assert(options === undefined || typeof options === "object", `the session's boundary was handed ${JSON.stringify(options)}, where gateStaging picks the pre-landing gate over the end-of-run sync`);
  const boundary = options.gateStaging ? gateStaging(options) : endOfRunSync(options);
  assert(boundary instanceof Promise, `the boundary answers with a promise of its outcome (${boundary && typeof boundary.then}), so the caller waits for the landing decision before it moves on`);
  return boundary;
}
