import { join, resolve } from "node:path";
import { STAGING_BRANCH, git, revOf, preflight } from "./afksync-base.mjs";
import { resolveGateConfigs, runPhaseGates } from "./afksync-gates.mjs";
import { nothingToSyncResult, land, boundaryState } from "./afksync-landing.mjs";
import { containerVeto } from "./afksync-containerveto.mjs";
import { reconcileFailedFf, reportRefused, publishGateRefusal } from "./afksync-reconcile.mjs";

export function endOfRunOptions(options = {}) {
  return {
    repoRoot: options.repoRoot ?? resolve(import.meta.dirname, "..", ".."),
    branch: options.branch ?? STAGING_BRANCH,
    base: options.base ?? process.env.AFKREPORT_BASE ?? "",
    deleteOnSuccess: options.deleteOnSuccess ?? true,
    onLanded: options.onLanded ?? null,
    landedTickets: options.landedTickets ?? null,
    declaredRed: options.declaredRed ?? null,
    out: options.out ?? process.stderr,
  };
}

export function syncPreflightRefusal(pre) {
  return { kind: "preflight", repair: pre.stderr, mergeErr: null, detail: pre.stderr };
}

export async function publishableHeadRefusal({ root, branch, hostBranch, commits, gateConfigs, out, landedTickets, declaredRed }) {
  if (commits <= 0) return null;
  const phases = await runPhaseGates({ phase: "pre-ff", gateConfigs, args: { root, branch, hostBranch }, out });
  if (phases) return reportRefused({ branch, hostBranch, refusal: phases.refusal, commits, out, fallbackKind: phases.gate.refusalKind });
  const anc = git(["merge-base", "--is-ancestor", "HEAD", branch], root);
  if (anc.status !== 0) return null;
  const t = git(["rev-parse", `${branch}^{tree}`], root);
  if (t.status !== 0) {
    return reportRefused({
      branch,
      hostBranch,
      refusal: {
        kind: "plumbing",
        repair: "resolving the staging branch's tree for the whole-tree gate failed — git's real output below; no merge was attempted (fail closed).",
        mergeErr: t.stderr,
        detail: t.stderr.trim(),
      },
      commits,
      out,
    });
  }
  const pub = await publishGateRefusal({ root, branch, hostBranch, commits, gateConfigs, tree: t.stdout.trim(), commit: branch, out, landedTickets });
  if (pub) return pub;
  const veto = await containerVeto({ declaredRed, root, commit: revOf(root, branch), out });
  if (veto) return reportRefused({ branch, hostBranch, refusal: veto, commits, out });
  return null;
}

export async function endOfRunSync(options = {}) {
  const { repoRoot, branch, base, deleteOnSuccess, onLanded, landedTickets, declaredRed, out } = endOfRunOptions(options);
  const gateConfigs = resolveGateConfigs(options);
  const root = resolve(repoRoot);
  const syncPath = join(root, "bin", "lib", "afksync.sh");
  const hostBranch = (git(["rev-parse", "--abbrev-ref", "HEAD"], root).stdout || "").trim() || "HEAD";

  const pre = preflight(syncPath, root);
  if (!pre.ok) return reportRefused({ branch, hostBranch, refusal: syncPreflightRefusal(pre), commits: 0, out });

  const state = boundaryState({ root, branch, base, deleteOnSuccess });
  if (!state) return nothingToSyncResult();

  const refused = await publishableHeadRefusal({ root, branch, hostBranch, commits: state.commits, gateConfigs, out, landedTickets, declaredRed });
  if (refused) return refused;

  const merge = git(["merge", "--ff-only", branch], root);
  if (merge.status === 0) {
    return land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits: state.commits, preMergeHead: state.preMergeHead, via: "ff" });
  }
  return reconcileFailedFf({ root, syncPath, branch, hostBranch, commits: state.commits, preMergeHead: state.preMergeHead, gateConfigs, out, merge, deleteOnSuccess, onLanded, landedTickets, declaredRed });
}
