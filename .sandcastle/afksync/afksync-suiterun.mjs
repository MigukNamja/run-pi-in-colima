import assert from "node:assert/strict";
import { hostToolGap, hostToolGapRefusal } from "./afksync-base.mjs";
import { runGateCommand, suiteEnv } from "./afksync-bounded.mjs";
import { domainStatusTable } from "./afksync-domains.mjs";
import { fitBlock } from "../afkq/afkq-consoleline.mjs";

export function suiteFailRefusal({ r, gate, logPath, full, tail }) {
  assert(typeof full === "string", `suiteFailRefusal greps the captured run for the host's own toolchain gap line before it blames the tree, and the caller handed it ${typeof full}, so a gate this host simply cannot run would be reported as a red suite to repair`);
  assert(Number.isFinite(gate.timeoutSecs) && gate.timeoutSecs > 0, `a killed verify run is refused by naming the hard ${JSON.stringify(gate.timeoutSecs)}s bound the run was given, and a bound that is not a number refuses the landing with no bound in it for the human to raise`);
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

export async function runMergedSuite({ wt, gate, logPath, verifyLog = null, verifyBase = null }) {
  assert(typeof wt === "string" && wt.length > 0, `runMergedSuite runs the gate's suite with the throwaway worktree as its working directory, and an empty one would run it in the launcher's own tree, where the range the gate declared is not the range being tested`);
  assert(typeof logPath === "string" && logPath.length > 0, `runMergedSuite captures the suite's output into logPath and hands the refusal its tail, and the caller handed it ${JSON.stringify(logPath)}, so a failing gate would refuse with no captured output to read`);
  const step = await runGateCommand({ cwd: wt, argv: gate.testArgv, timeoutSecs: gate.timeoutSecs, logPath, env: suiteEnv({ verifyLog, verifyBase }) });
  if (step.r.status === 0) return null;
  return suiteFailRefusal({ r: step.r, gate, logPath, full: step.full, tail: step.tail });
}

export function gateProgressLine({ branch, hostBranch, gate, ff, rebase = false }) {
  assert(Number.isFinite(gate.timeoutSecs), `gateProgressLine prints the per-step bound the gate will hold the run to (${JSON.stringify(gate.timeoutSecs)}s), and a gate with no bound would print a line promising a kill that cannot come`);
  assert(rebase === false || typeof hostBranch === "string", `gateProgressLine tells the reader the tree was tested rebased onto ${JSON.stringify(hostBranch)}, and a line claiming a rebase with no branch to rebase onto would tell the human a tree was tested that was not`);
  const what = rebase ? "rebased" : ff ? "whole" : "merged";
  const rebaseLine = rebase ? `${fitBlock(`==> The AFK run's sync: ${branch} rebases onto ${hostBranch}'s tip (one gated attempt).`)}\n` : "";
  return (
    `==> The AFK run's sync is testing the ${what} tree before landing.\n` +
    rebaseLine +
    `==> The AFK run's sync: verify only, deps cached, up to ${gate.timeoutSecs}s each, quiet.\n`
  );
}

export function suiteReuseLine({ branch, pass }) {
  assert(typeof pass.tip === "string", `suiteReuseLine names the tip whose whole-tree pass is being reused, ${JSON.stringify(pass.tip)}, and the recorded pass carries no tip, so the run would claim a pass for a tree it never tested`);
  assert(typeof pass.testedAt === "string" && pass.testedAt.length > 0, `suiteReuseLine names when that tip was tested (${JSON.stringify(pass.testedAt)}), and a recorded pass with no time on it cannot be judged stale by the next boundary`);
  return (
    `==> The AFK run's sync reuses the recorded whole-tree pass for ${branch}.\n` +
    `==> The AFK run's sync: tip ${(pass.tip || "").slice(0, 12)}, tested ${pass.testedAt}.\n`
  );
}
