import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { git } from "./afksync-base.mjs";
import { readEgressDenyPlan, egressProbeRefusal } from "./afksync-egress.mjs";
import { keepGateLog, installMergedDeps } from "./afksync-mergedtree.mjs";
import { readSuitePass, writeSuitePass } from "./afksync-suitecfg.mjs";
import { suiteReuseLine } from "./afksync-suiterun.mjs";

export function passStillFresh(pass, keys) {
  return Boolean(pass) && pass.tip === keys.tip && pass.head === keys.head && pass.tree === keys.tree;
}

export function treePassStillFresh(pass, keys) {
  return Boolean(pass) && pass.tree === keys.tree && pass.head === keys.head;
}

export function materializeGateCommit({ root, tree, branch, commit }) {
  if (commit) return { sha: commit, refusal: null };
  const probe = git(
    ["commit-tree", tree, "-p", "HEAD", "-p", branch, "-m", `suite-gate probe: merged tree of ${branch} (never referenced by any branch)`],
    root,
  );
  if (probe.status === 0 && (probe.stdout || "").trim()) return { sha: probe.stdout.trim(), refusal: null };
  return {
    sha: null,
    refusal: {
      kind: "plumbing",
      repair: "materializing the merged tree for the whole-tree gate (git commit-tree) failed — git's real output below; no merge was attempted.",
      mergeErr: probe.stderr,
      detail: probe.stderr.trim(),
    },
  };
}

export function recordPassBestEffort({ root, keys, out }) {
  try {
    writeSuitePass(root, { ...keys, testedAt: new Date().toISOString() });
  } catch (e) {
    out.write(`WARNING: the whole-tree gate passed but recording the pass failed (${e?.message ?? e}) — the next boundary re-runs the gate.\n`);
  }
}

export function suiteFreshPass({ root, keys, branch, out, treeKeyed = false }) {
  const pass = readSuitePass(root);
  if (!(treeKeyed ? treePassStillFresh(pass, keys) : passStillFresh(pass, keys))) return false;
  out.write(suiteReuseLine({ branch, pass, treeKeyed }));
  return true;
}

export function clearVerifyLogBestEffort({ verifyLog, wtBase, subject, out }) {
  try {
    rmSync(dirname(verifyLog), { recursive: true, force: true });
  } catch (e) {
    out.write(`WARNING: ${subject} passed but clearing its per-domain TAP directory failed (${e?.message ?? e}) — .sandcastle/logs/gate-${wtBase}/ keeps the green run's logs.\n`);
  }
}

export function hasArgv(argv) {
  return Array.isArray(argv) && argv.length > 0;
}

export async function prepareGateWorktree({ root, wt, gate, logPath, verifyLog = null, out = null }) {
  const keep = (refusal) => ({ refusal: keepGateLog({ root, wt, logPath, refusal, verifyLog }) });
  const installed = await installMergedDeps({ wt, gate, logPath, root, out });
  if (installed) return keep(installed);
  const deny = readEgressDenyPlan(wt);
  const probe = deny.absent ? null : egressProbeRefusal({ deny, logPath, wt });
  return probe ? keep(probe) : { deny };
}
