import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { readGateLog } from "./afksync-gatelog.mjs";
import { runCoverageCapture } from "./afksync-capturerun.mjs";
import { captureRecordState } from "./afksync-coveragegate.mjs";
import { passStillFresh, recordGatePass, reuseGatePass, clearVerifyLogBestEffort, hasArgv, prepareGateWorktree } from "./afksync-freshness.mjs";
import { addGateWorktree, gateKeysFor, gateTempPaths, removeGateWorktree } from "./afksync-gatetree.mjs";
import { keepGateLog } from "./afksync-mergedtree.mjs";
import { suiteBashRefusal, readSuitePass, writeSuitePass } from "./afksync-suitecfg.mjs";
import { gateMisconfigRefusal } from "../afkdeepgate.mjs";
import { runMergedSuite, gateProgressLine, suiteReuseLine } from "./afksync-suiterun.mjs";

export function hostMergeBase({ wt, hostBranch }) {
  assert(typeof wt === "string" && wt.length > 0, `hostMergeBase asks git for the merge base inside the throwaway worktree, and an empty one would ask in the launcher's own tree, so the suite would be measured against a base this gate never built`);
  assert(typeof hostBranch === "string" && hostBranch.length > 0, `the suite is told what it is measured against, and the merge base of ${JSON.stringify(hostBranch)} and HEAD is the host's tip the candidate lands onto`);
  const r = spawnSync("git", ["-C", wt, "merge-base", hostBranch, "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

export async function runWholeTreeSteps({ root, tree, branch, hostBranch, gate, wt, logPath, verifyLog, wtBase, keys, out, commit, rebase = false, what, subject }) {
  assert(typeof root === "string" && root.length > 0, `the whole-tree gate records the pass it just earned and clears its verify log under ${JSON.stringify(root)}, and an empty root would record that pass against the launcher's own tree`);
  assert(typeof verifyLog === "string" && verifyLog.length > 0, `this step makes the directory holding the captured verify run and clears that file once the pass is recorded, so a path that is not one would leave the previous run's log for the next boundary to read as this one's output`);
  const added = addGateWorktree({ root, tree, branch, commit, wt, what });
  if (added.refusal) return { refusal: added.refusal };
  mkdirSync(dirname(verifyLog), { recursive: true });
  out.write(gateProgressLine({ branch, hostBranch, gate, ff: commit != null, rebase }));
  const prep = await prepareGateWorktree({ root, wt, gate, logPath, verifyLog, out });
  if (prep.refusal) return prep;
  const suite = await runMergedSuite({ wt, gate, logPath, verifyLog, verifyBase: hostMergeBase({ wt, hostBranch }) });
  if (suite) return { refusal: keepGateLog({ root, wt, logPath, refusal: suite, verifyLog }) };
  if (hasArgv(gate.captureArgv)) {
    const capture = await runCoverageCapture({ root, wt, gate, logPath, keys });
    if (capture) return { refusal: keepGateLog({ root, wt, logPath, refusal: capture, verifyLog }) };
  }
  recordGatePass({ root, keys, out, gate: "whole-tree", reRun: "the gate", writePass: writeSuitePass });
  clearVerifyLogBestEffort({ verifyLog, wtBase, subject, out });
  return { refusal: null };
}

export function captureTopUpLines({ branch, why, gate }) {
  assert(Number.isFinite(gate.timeoutSecs) && gate.timeoutSecs > 0, `the top-up line tells the reader each capture step is held to the gate's bound (${JSON.stringify(gate.timeoutSecs)}s), and a line promising a bound the gate does not hold to would be wrong about the run`);
  assert(typeof why === "string" && why.length > 0, `the top-up line says why the recorded pass is not trusted outright (${JSON.stringify(why)}), and an empty one would tell the human a capture ran for no stated reason`);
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
  assert(typeof tree === "string" && tree.length > 0, `the top-up first asks whether THIS tree's capture record is fresh, and the record is keyed by the tree, so an empty tree would judge no capture record at all`);
  assert(typeof root === "string" && root.length > 0, `the top-up builds its throwaway worktree and its log under ${JSON.stringify(root)}, and an empty root would build them in the launcher's own tree`);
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
    const capture = await runCoverageCapture({ root, wt, gate, logPath, keys });
    if (capture) return keepGateLog({ root, wt, logPath, refusal: capture });
    return null;
  } finally {
    removeGateWorktree({ root, wt, logPath });
  }
}

export async function gateWholeTree({ root, tree, branch, hostBranch, gate, out, commit = null, gateKeys = null, treeKeyed = false, rebase = false }) {
  assert(typeof tree === "string" && tree.length > 0, `the whole-tree gate keys the pass it records by the tree it tested, and an empty tree would record a pass against no tree, so the next boundary would read it as fresh for a tree that was never tested`);
  assert(typeof branch === "string" && branch.length > 0, `the gate builds its worktree on the branch under test and names that branch in the run's progress line, and an empty one would announce a gate over no branch`);
  const misconfig = gateMisconfigRefusal({ gate, argv: gate?.testArgv, kind: "suite", repair: "the whole-tree gate is misconfigured (no test command) — the tree cannot be tested host-side, so nothing lands (fail closed: no untested tree ever lands).", detail: "suite gate misconfigured" });
  if (misconfig) return misconfig;
  const bash = suiteBashRefusal(gate);
  if (bash) return bash;
  const keys = gateKeysFor({ root, tree, branch, gateKeys });
  if (reuseGatePass({ root, keys, branch, out, treeKeyed, gate: "whole-tree", readPass: readSuitePass, reuseLine: suiteReuseLine })) {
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
  assert(typeof root === "string" && root.length > 0, `the precheck reads the recorded whole-tree pass out of ${JSON.stringify(root)} to say whether the landing candidate's run can be skipped, and an empty root would read the pass of whatever tree the launcher happens to sit in`);
  assert(typeof tree === "string" && tree.length > 0, `the precheck compares the recorded pass against the tip, the host tip and the tree together, so an empty tree would match a pass recorded for no tree at all`);
  const misconfig = gateMisconfigRefusal({ gate, argv: gate?.testArgv, kind: "suite", repair: "the whole-tree gate is misconfigured (no test command) — the tree cannot be tested host-side, so nothing lands (fail closed: no untested tree ever lands).", detail: "suite gate misconfigured" });
  if (misconfig) return { refusal: misconfig };
  const bash = suiteBashRefusal(gate);
  if (bash) return { refusal: bash };
  if (passStillFresh(readSuitePass(root), { tip, head, tree })) return { reused: true };
  return { willRun: true };
}

export async function runCandidateHostGate({ root, tree, tip, head, gate, out, commit = null }) {
  assert(typeof tip === "string" && tip.length > 0, `the landing candidate's run is judged against the tip it tested (${JSON.stringify(tip)}), and an empty tip would match a pass recorded for a different tree`);
  assert(typeof head === "string" && head.length > 0, `the candidate's pass is keyed by the host tip it lands onto too (${JSON.stringify(head)}), and an empty one would read a pass recorded against another host tip as this run's`);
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
