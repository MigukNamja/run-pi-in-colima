import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { readGateLog } from "./afksync-gatelog.mjs";
import { runCoverageCapture } from "./afksync-capturerun.mjs";
import { captureRecordState } from "./afksync-coveragegate.mjs";
import { passStillFresh, recordPassBestEffort, suiteFreshPass, clearVerifyLogBestEffort, hasArgv, prepareGateWorktree } from "./afksync-freshness.mjs";
import { suiteGateMisconfigRefusal } from "./afksync-gates.mjs";
import { addGateWorktree, gateKeysFor, gateTempPaths, removeGateWorktree } from "./afksync-gatetree.mjs";
import { keepGateLog } from "./afksync-mergedtree.mjs";
import { suiteBashRefusal, readSuitePass } from "./afksync-suitecfg.mjs";
import { runMergedSuite, gateProgressLine, suiteReuseLine } from "./afksync-suiterun.mjs";

export function hostMergeBase({ wt, hostBranch }) {
  const r = spawnSync("git", ["-C", wt, "merge-base", hostBranch, "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

export async function runWholeTreeSteps({ root, tree, branch, hostBranch, gate, wt, logPath, verifyLog, wtBase, keys, out, commit, rebase = false, what, subject }) {
  const added = addGateWorktree({ root, tree, branch, commit, wt, what });
  if (added.refusal) return { refusal: added.refusal };
  mkdirSync(dirname(verifyLog), { recursive: true });
  out.write(gateProgressLine({ branch, hostBranch, gate, ff: commit != null, rebase }));
  const prep = await prepareGateWorktree({ root, wt, gate, logPath, verifyLog, out });
  if (prep.refusal) return prep;
  const suite = await runMergedSuite({ wt, gate, logPath, verifyLog, verifyBase: hostMergeBase({ wt, hostBranch }), deny: prep.deny });
  if (suite) return { refusal: keepGateLog({ root, wt, logPath, refusal: suite, verifyLog }) };
  if (hasArgv(gate.captureArgv)) {
    const capture = await runCoverageCapture({ root, wt, gate, logPath, keys, deny: prep.deny });
    if (capture) return { refusal: keepGateLog({ root, wt, logPath, refusal: capture, verifyLog }) };
  }
  recordPassBestEffort({ root, keys, out });
  clearVerifyLogBestEffort({ verifyLog, wtBase, subject, out });
  return { refusal: null };
}

export function captureTopUpLines({ branch, why, gate }) {
  return (
    `==> The AFK run's sync reuses the recorded pass; capturing coverage first.\n` +
    `    ${branch}: ${why}, so the capture steps (dependency install, the suite re-run under NODE_V8_COVERAGE, the lcov conversion) run in a throwaway worktree, ` +
    `up to ${gate.timeoutSecs}s per step; the verify run is not re-run — the recorded pass stands (the #663 reuse-path decoupling).\n`
  );
}

/**
 * The reuse-path capture top-up (#663): a fresh recorded pass may
 * skip the suite's verify run, never the capture — when the judged tree's own
 * capture record is missing, stale, or foreign, the reuse runs the capture
 * steps (dependency install, then the suite re-run under NODE_V8_COVERAGE,
 * then the lcov conversion) in a throwaway worktree of its own, so the
 * coverage gate always scores this tree's own basis. A capture that fails
 * refuses (kind "suite") — never a pass, never a silent skip. A gate that
 * declares no capture step has nothing to top up: the capture-less reuse
 * stands and the coverage gate refuses it measured-only.
 */

export async function reuseCaptureTopUp({ root, tree, branch, hostBranch, gate, keys, out, commit = null }) {
  if (!hasArgv(gate.captureArgv)) return null;
  const state = captureRecordState({ root, tree });
  if (state.fresh) return null;
  out.write(captureTopUpLines({ branch, why: state.why, gate }));
  mkdirSync(join(root, "tmp"), { recursive: true });
  const { wt, logPath } = gateTempPaths(root, "afk-recapture");
  try {
    const added = addGateWorktree({ root, tree, branch, commit, wt, what: " for the reuse path's capture" });
    if (added.refusal) return added.refusal;
    const prep = await prepareGateWorktree({ root, wt, gate, logPath, out });
    if (prep.refusal) return prep.refusal;
    const capture = await runCoverageCapture({ root, wt, gate, logPath, keys, deny: prep.deny });
    if (capture) return keepGateLog({ root, wt, logPath, refusal: capture });
    return null;
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}

export async function gateWholeTree({ root, tree, branch, hostBranch, gate, out, commit = null, gateKeys = null, treeKeyed = false, rebase = false }) {
  const misconfig = suiteGateMisconfigRefusal(gate);
  if (misconfig) return misconfig;
  const bash = suiteBashRefusal(gate);
  if (bash) return bash;
  const keys = gateKeysFor({ root, tree, branch, gateKeys });
  if (suiteFreshPass({ root, keys, branch, out, treeKeyed })) {
    const refusal = await reuseCaptureTopUp({ root, tree, branch, hostBranch, gate, keys, out, commit });
    if (refusal) return refusal;
    return null;
  }
  mkdirSync(join(root, "tmp"), { recursive: true });
  const { wt, logPath, verifyLog, wtBase } = gateTempPaths(root, "afk-reconcile");
  try {
    const step = await runWholeTreeSteps({ root, tree, branch, hostBranch, gate, wt, logPath, verifyLog, wtBase, keys, out, commit, rebase, what: "", subject: "the whole-tree gate" });
    if (step.refusal) return step.refusal;
    return null;
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}

export function candidateHostGatePrecheck({ root, tip, head, tree, gate }) {
  const misconfig = suiteGateMisconfigRefusal(gate);
  if (misconfig) return { refusal: misconfig };
  const bash = suiteBashRefusal(gate);
  if (bash) return { refusal: bash };
  if (passStillFresh(readSuitePass(root), { tip, head, tree })) return { reused: true };
  return { willRun: true };
}

export async function runCandidateHostGate({ root, tree, tip, head, gate, out, commit = null }) {
  const pre = candidateHostGatePrecheck({ root, tip, head, tree, gate });
  if (pre.refusal) return { refusal: pre.refusal };
  if (pre.reused) {
    out.write(suiteReuseLine({ branch: "afk/staging", pass: readSuitePass(root) }));
    const refusal = await reuseCaptureTopUp({ root, tree, branch: "afk/staging", hostBranch: "main", gate, keys: { tip, head, tree }, out, commit });
    if (refusal) return { refusal };
    return { reused: true };
  }
  mkdirSync(join(root, "tmp"), { recursive: true });
  const { wt, logPath, verifyLog, wtBase } = gateTempPaths(root, "afk-candidate");
  try {
    const step = await runWholeTreeSteps({ root, tree, branch: "afk/staging", hostBranch: "main", gate, wt, logPath, verifyLog, wtBase, keys: { tip, head, tree }, out, commit, what: " for the landing candidate's host run", subject: "the landing candidate's host run" });
    if (step.refusal) return { refusal: step.refusal };
    return { transcript: readGateLog(logPath) };
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}
