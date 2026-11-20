import { resolve } from "node:path";
import { git, revOf } from "./afksync-base.mjs";
import { endOfRunOptions, endOfRunSync } from "./afksync-endofrun.mjs";
import { resolveGateConfigs, runPhaseGates } from "./afksync-gates.mjs";
import { nothingToSyncResult, revCount, baseRangeHasCommits } from "./afksync-landing.mjs";
import { containerVeto } from "./afksync-containerveto.mjs";
import { reportRefused } from "./afksync-reconcile.mjs";

export const GATE_STAGING_ENV = "AFK_GATE_STAGING";

export function gateStagingFromEnv(env = process.env) {
  return !["0", "false", "off", "no"].includes(String(env[GATE_STAGING_ENV] ?? "").trim().toLowerCase());
}

export function conflictResult(commits, pinnedMain, detail) {
  return { outcome: "conflict", kind: null, deleted: false, commits, detail, pinnedMain };
}

export function stagedResult({ commits, pinnedMain, candidate, tree, stagingTip }) {
  return { outcome: "staged", kind: null, deleted: false, commits, detail: null, pinnedMain, candidate, tree, stagingTip };
}

export function stagingCommits({ root, branch, base, deleteOnSuccess, pinnedMain }) {
  if (git(["rev-parse", "--verify", "--quiet", branch], root).status !== 0) return null;
  if (!deleteOnSuccess && !baseRangeHasCommits({ root, base, branch })) return null;
  return revCount(root, `${pinnedMain}..${branch}`);
}

export function plumbingRefusal(repair, r) {
  return { kind: "plumbing", repair, mergeErr: r.stderr, detail: r.stderr.trim() };
}

export function mergeTreeOf({ root, pinnedMain, branch, mainBranch }) {
  const mt = git(["merge-tree", "--write-tree", pinnedMain, branch], root);
  if (mt.status === 1) return { conflict: (mt.stdout || mt.stderr).trim() || "merge-tree conflict" };
  const tree = (mt.stdout || "").split("\n")[0].trim();
  if (mt.status === 0 && tree) return { tree };
  return { refusal: plumbingRefusal(`the read-only merge pre-check (git merge-tree) of ${branch} against ${mainBranch}@${pinnedMain.slice(0, 12)} failed — git's real output below; nothing was gated (fail closed).`, mt) };
}

export function candidateOf({ root, pinnedMain, branch, mainBranch }) {
  const merged = mergeTreeOf({ root, pinnedMain, branch, mainBranch });
  if (!merged.tree) return merged;
  const commit = git(["commit-tree", merged.tree, "-p", pinnedMain, "-p", branch, "-m", `staging gate candidate: ${branch} merged onto ${mainBranch}@${pinnedMain.slice(0, 12)} (never referenced by any branch)`], root);
  const sha = (commit.stdout || "").trim();
  if (commit.status === 0 && sha) return { tree: merged.tree, candidate: sha };
  return { refusal: plumbingRefusal("materializing the staging gate candidate (git commit-tree) failed — git's real output below; nothing was gated.", commit) };
}

export async function candidatePhaseRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, out }) {
  const phases = await runPhaseGates({ phase: "pre-ff", gateConfigs, args: { root, branch, hostBranch, baseRef: pinnedMain }, out });
  if (!phases) return null;
  return reportRefused({ branch, hostBranch, refusal: phases.refusal, commits, out, fallbackKind: phases.gate.refusalKind });
}

export async function candidateGateRefusal({ root, branch, hostBranch, pinnedMain, commits, gateConfigs, tree, candidate, out, landedTickets, declaredRed }) {
  const gateKeys = { tip: candidate, head: pinnedMain, tree };
  try {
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
  const pinnedMain = revOf(root, `refs/heads/${hostBranch}`);
  if (!pinnedMain) {
    return reportRefused({ branch, hostBranch, refusal: { kind: "plumbing", repair: `${hostBranch} does not resolve to a commit — nothing was gated (fail closed).`, mergeErr: null, detail: `${hostBranch} unresolved` }, commits: 0, out });
  }
  const commits = stagingCommits({ root, branch, base, deleteOnSuccess, pinnedMain });
  if (commits === null || commits <= 0) return nothingToSyncResult();
  const stagingTip = revOf(root, branch);
  const built = candidateOf({ root, pinnedMain, branch, mainBranch: hostBranch });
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
  return options.gateStaging ? gateStaging(options) : endOfRunSync(options);
}
