import { hostToolGap, hostToolGapRefusal } from "./afksync-base.mjs";
import { runGateCommand } from "./afksync-bounded.mjs";
import { domainStatusTable } from "./afksync-domains.mjs";
import { fitBlock } from "../afkq/afkq-consoleline.mjs";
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

export async function runMergedSuite({ wt, gate, logPath, verifyLog = null, verifyBase = null, deny }) {
  const argv = deny.absent ? gate.testArgv : egressPlanArgv({ deny, gate });
  const step = await runGateCommand({ cwd: wt, argv, timeoutSecs: gate.timeoutSecs, logPath, env: suiteEnv({ verifyLog, verifyBase }) });
  if (step.r.status === 0) return null;
  return suiteFailRefusal({ r: step.r, gate, logPath, full: step.full, tail: step.tail });
}

export function gateProgressLine({ branch, hostBranch, gate, ff, rebase = false }) {
  const what = rebase ? "rebased" : ff ? "whole" : "merged";
  const rebaseLine = rebase ? `${fitBlock(`==> The AFK run's sync: ${branch} rebases onto ${hostBranch}'s tip (one gated attempt).`)}\n` : "";
  return (
    `==> The AFK run's sync is testing the ${what} tree before landing.\n` +
    rebaseLine +
    `==> The AFK run's sync: verify only, deps cached, up to ${gate.timeoutSecs}s each, quiet.\n`
  );
}

export function suiteReuseLine({ branch, pass }) {
  return (
    `==> The AFK run's sync reuses the recorded whole-tree pass for ${branch}.\n` +
    `==> The AFK run's sync: tip ${(pass.tip || "").slice(0, 12)}, tested ${pass.testedAt}.\n`
  );
}
