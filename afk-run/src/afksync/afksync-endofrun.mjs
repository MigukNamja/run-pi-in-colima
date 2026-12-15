import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { STAGING_BRANCH, afksyncGit, revOf, preflight } from "./afksync-base.mjs";
import { resolveGateConfigs, runPhaseGates } from "./afksync-gates.mjs";
import { nothingToSyncResult, land, boundaryState } from "./afksync-landing.mjs";
import { containerVeto } from "./afksync-containerveto.mjs";
import { reconcileFailedFf, reportRefused, publishGateRefusal } from "./afksync-reconcile.mjs";

export function endOfRunOptions(options = {}) {
  assert(typeof options === "object", `endOfRunOptions fills the boundary's own defaults into ${JSON.stringify(options)}, and a caller hands it options or nothing`);
  const resolved = {
    repoRoot: options.repoRoot ?? resolve(import.meta.dirname, "..", ".."),
    branch: options.branch ?? STAGING_BRANCH,
    base: options.base ?? process.env.AFKREPORT_BASE ?? "",
    deleteOnSuccess: options.deleteOnSuccess ?? true,
    onLanded: options.onLanded ?? null,
    landedTickets: options.landedTickets ?? null,
    declaredRed: options.declaredRed ?? null,
    out: options.out ?? process.stderr,
  };
  assert(typeof resolved.repoRoot === "string", `the boundary syncs from ${JSON.stringify(resolved.repoRoot)}, and a root that is not a path would run every git call in the wrong tree`);
  return resolved;
}

export function syncPreflightRefusal(pre) {
  assert(typeof pre === "object" && pre !== null, `the preflight refusal is built from the sync's own preflight record, which arrived as ${typeof pre}`);
  assert(typeof pre.stderr === "string", `the preflight refusal carries git's real output (${JSON.stringify(pre.stderr?.slice(0, 60))}), so the human sees what the sync itself printed`);
  return { kind: "preflight", repair: pre.stderr, mergeErr: null, detail: pre.stderr };
}

export async function publishableHeadRefusal({ root, branch, hostBranch, commits, gateConfigs, out, landedTickets, declaredRed }) {
  assert(Number.isInteger(commits), `publishableHeadRefusal judges ${JSON.stringify(commits)} commit(s) on ${branch} before the boundary publishes them`);
  assert(gateConfigs instanceof Map, `publishableHeadRefusal runs the pre-ff gates with their resolved configurations, and the map arrived as ${typeof gateConfigs}`);
  if (commits <= 0) return null;
  const phases = await runPhaseGates({ phase: "pre-ff", gateConfigs, args: { root, branch, hostBranch }, out });
  if (phases) return reportRefused({ branch, hostBranch, refusal: phases.refusal, commits, out, fallbackKind: phases.gate.refusalKind });
  const anc = afksyncGit(["merge-base", "--is-ancestor", "HEAD", branch], root);
  if (anc.status !== 0) return null;
  const t = afksyncGit(["rev-parse", `${branch}^{tree}`], root);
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
  assert(options === undefined || typeof options === "object", `endOfRunSync is the boundary's own entry point and takes ${JSON.stringify(options)} as its options`);
  const { repoRoot, branch, base, deleteOnSuccess, onLanded, landedTickets, declaredRed, out } = endOfRunOptions(options);
  const gateConfigs = resolveGateConfigs(options);
  const root = resolve(repoRoot);
  assert(typeof root === "string" && root.length > 0, `the boundary publishes ${branch} from ${JSON.stringify(root)}, which is where every gate and git call it makes runs`);
  const syncPath = join(root, "bin", "lib", "afksync.sh");
  const hostBranch = (afksyncGit(["rev-parse", "--abbrev-ref", "HEAD"], root).stdout || "").trim() || "HEAD";

  const pre = preflight(syncPath, root);
  if (!pre.ok) return reportRefused({ branch, hostBranch, refusal: syncPreflightRefusal(pre), commits: 0, out });

  const state = boundaryState({ root, branch, base, deleteOnSuccess });
  if (!state) return nothingToSyncResult();

  const refused = await publishableHeadRefusal({ root, branch, hostBranch, commits: state.commits, gateConfigs, out, landedTickets, declaredRed });
  if (refused) return refused;

  const merge = afksyncGit(["merge", "--ff-only", branch], root);
  if (merge.status === 0) {
    return land({ root, branch, hostBranch, deleteOnSuccess, onLanded, out, commits: state.commits, preMergeHead: state.preMergeHead, via: "ff" });
  }
  return reconcileFailedFf({ root, syncPath, branch, hostBranch, commits: state.commits, preMergeHead: state.preMergeHead, gateConfigs, out, merge, deleteOnSuccess, onLanded, landedTickets, declaredRed });
}
