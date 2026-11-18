import { hostToolGap, hostToolGapRefusal } from "./afksync-base.mjs";
import { runGateCommand } from "./afksync-bounded.mjs";
import { domainStatusTable } from "./afksync-domains.mjs";
import { egressPlanArgv, suiteEnv } from "./afksync-egress.mjs";

export function suiteFailRefusal({ r, gate, logPath, full, tail }) {
  const gap = r.timedOut ? null : hostToolGap(full);
  if (gap) return hostToolGapRefusal({ gap, logPath });
  const table = r.timedOut ? `\n${domainStatusTable(full)}` : "";
  return {
    kind: "suite",
    repair:
      r.timedOut
        ? `the whole-tree gate's verify run (CI=true npm run verify -- --all --strict) exceeded the hard ${gate.timeoutSecs}s bound (AFK_TEST_TIMEOUT_SECS) and was killed — no unverified tree ever lands; the captured partial output is below. Raise AFK_TEST_TIMEOUT_SECS only if the whole-tree run is legitimately slow, never to wave the gate.${table}`
        : "the whole-tree gate's verify run (CI=true npm run verify -- --all --strict) failed in the throwaway worktree — no unverified tree ever lands; the captured output is below. Residual: a repair session (merge main INTO the staging branch, or rebase the staging branch onto main — the gate green either way).",
    mergeErr: tail,
    detail: `whole-tree gate ${r.timedOut ? "timed out" : "failed"}: ${r.error ?? ""}`.trim(),
  };
}

export async function runMergedSuite({ wt, gate, logPath, verifyLog = null, deny }) {
  const argv = deny.absent ? gate.testArgv : egressPlanArgv({ deny, gate });
  const step = await runGateCommand({ cwd: wt, argv, timeoutSecs: gate.timeoutSecs, logPath, env: suiteEnv({ verifyLog }) });
  if (step.r.status === 0) return null;
  return suiteFailRefusal({ r: step.r, gate, logPath, full: step.full, tail: step.tail });
}

export function gateProgressLine({ branch, hostBranch, gate, ff, rebase = false }) {
  const judge = rebase
    ? `${branch} rebases onto ${hostBranch}'s tip (one gated attempt; a conflict falls back to the gated reconcile merge) — the publishable tree is the rebased tree`
    : ff
      ? `${branch} fast-forwards ${hostBranch} — the publishable tree is the staging tip's tree`
      : `${branch} is ahead of ${hostBranch} and the merge is not a fast-forward — the publishable tree is the merged tree`;
  return (
    `==> The AFK run's sync is ${rebase ? "testing the rebased tree before landing" : ff ? "testing the whole tree before landing" : "testing the merged tree before landing"} — ${judge}; ` +
    `dependency install + the whole-tree gate (CI=true npm run verify -- --all --strict) run in a throwaway worktree, up to ${gate.timeoutSecs}s each, output captured (silence here is expected).\n`
  );
}

export function suiteReuseLine({ branch, pass, treeKeyed = false }) {
  return treeKeyed
    ? `==> The AFK run's sync reuses the recorded whole-tree pass for ${branch} (${(pass.tip || "").slice(0, 12)}, recorded ${pass.testedAt}) — the record keys on the tree oid: the rebased tree and the base it was tested against are unchanged, so the gate stands; ` +
      `a different tree or a base movement moves a key and forces a rerun.\n`
    : `==> The AFK run's sync reuses the recorded whole-tree pass for ${branch} (${(pass.tip || "").slice(0, 12)}, recorded ${pass.testedAt}) — the tested tree of the publishable head and both tips are unchanged, so the gate stands; ` +
      `a repair commit, a reconciliation, or base movement moves a key and forces a rerun.\n`;
}
