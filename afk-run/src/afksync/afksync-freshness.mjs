import assert from "node:assert/strict";

import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { afksyncGit } from "./afksync-base.mjs";
import { keepGateLog, installMergedDeps } from "./afksync-mergedtree.mjs";
import { readSuitePass, writeSuitePass } from "./afksync-suitecfg.mjs";
import { suiteReuseLine } from "./afksync-suiterun.mjs";

export function passStillFresh(pass, keys) {
  assert(typeof keys === "object", `passStillFresh compared the recorded whole-tree pass against the gate's freshness keys, which arrived as ${typeof keys} and carry .tip, .head and .tree — a key set that is not an object reads as no recorded oid at all`);
  assert(["tip", "head", "tree"].every((k) => typeof keys[k] === "string"), `passStillFresh reused the recorded pass on the strength of ${JSON.stringify({ tip: keys.tip, head: keys.head, tree: keys.tree })}, and reuse means the suite did not run at those oids — an oid that is not a string matches a pass no tree ever recorded`);
  return Boolean(pass) && pass.tip === keys.tip && pass.head === keys.head && pass.tree === keys.tree;
}

export function treePassStillFresh(pass, keys) {
  assert(typeof keys.tree === "string", `the tree-keyed check reused a whole-tree pass against tree ${JSON.stringify(keys.tree)} without re-running the gate, and the tree oid is the whole of what it keys on — one that is not a string reuses a pass made against a different tree`);
  assert(typeof keys.head === "string", `the tree-keyed check also keyed the pass on HEAD ${JSON.stringify(keys.head)}, the commit the tree was materialised from — an oid that is not a string reuses a pass made against a different commit`);
  return Boolean(pass) && pass.tree === keys.tree && pass.head === keys.head;
}

export function materializeGateCommit({ root, tree, branch, commit }) {
  assert(commit == null || typeof commit === "string", `materializeGateCommit short-circuited the commit-tree probe with ${JSON.stringify(commit)} as the gate's commit, and the caller hands it the candidate's own oid or nothing — an oid that is not a string would run the whole-tree gate at a commit git cannot resolve`);
  assert(typeof root === "string" && root.length > 0, `materializeGateCommit built the probe commit with git commit-tree at root, and a root of ${JSON.stringify(root)} would build it in a repository that does not hold the merged tree`);
  if (commit) return { sha: commit, refusal: null };
  const probe = afksyncGit(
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

export function recordGatePass({ root, keys, out, gate, reRun, writePass }) {
  assert(typeof out?.write === "function", `recordGatePass reports a recording failure by writing to out, and out arrived as ${typeof out}, so the warning the operator reads would be lost exactly when the ${gate} gate's pass went unrecorded`);
  assert(typeof keys === "object" && keys !== null, `recordGatePass recorded the ${gate} gate's pass under ${JSON.stringify(keys)}, which is what the next boundary compares against its own keys — a key set that is not an object records a pass no freshness check can match, and the gate re-runs at every boundary`);
  try {
    writePass(root, { ...keys, testedAt: new Date().toISOString() });
  } catch (e) {
    out.write(`WARNING: the ${gate} gate passed but recording the pass failed (${e?.message ?? e}) — the next boundary re-runs ${reRun}.\n`);
  }
}

export function reuseGatePass({ root, keys, branch, out, treeKeyed = false, gate, readPass, reuseLine, afterReuse = null }) {
  assert(typeof root === "string" && root.length > 0, `reuseGatePass read the recorded ${gate} gate pass at root and reuses that gate when it still matches, and an empty root reads the pass recorded in the launcher's working directory — another tree's green run would skip this tree's gate`);
  assert(typeof branch === "string" && branch.length > 0, `reuseGatePass told the operator it is reusing the recorded pass for ${JSON.stringify(branch)}, the branch the pass was recorded on — a branch that is not named would attribute another branch's green run to this one`);
  assert(keys !== null && typeof keys === "object", `reuseGatePass compares the recorded ${gate} gate pass against ${JSON.stringify(keys)} to decide whether a whole-tree result still applies, and passStillFresh reads .tip, .head and .tree off those keys, so a non-record would decide that by reading undefined`);
  assert(typeof out?.write === "function", `reuseGatePass prints the reuse line to out before it hands the pass back, and out arrived as ${typeof out}, so the log would show a re-run with no record of the pass being reused`);
  const pass = readPass(root);
  if (!(treeKeyed ? treePassStillFresh(pass, keys) : passStillFresh(pass, keys))) return false;
  out.write(reuseLine({ branch, pass, treeKeyed }));
  if (afterReuse) afterReuse(root);
  return true;
}

export function clearVerifyLogBestEffort({ verifyLog, wtBase, subject, out }) {
  assert(typeof verifyLog === "string" && verifyLog.length > 0, `clearVerifyLogBestEffort removes dirname(verifyLog) recursively after ${JSON.stringify(subject)} passed, and a verifyLog of ${JSON.stringify(verifyLog)} has dirname "." — the per-domain TAP directory of a gate that passed would take the launcher's working directory down with it`);
  assert(typeof subject === "string" && subject.length > 0, `clearVerifyLogBestEffort names ${JSON.stringify(subject)} in the warning it writes when the TAP directory cannot be cleared, and that warning is the operator's account of which gate passed and whose logs were kept`);
  try {
    rmSync(dirname(verifyLog), { recursive: true, force: true });
  } catch (e) {
    out.write(`WARNING: ${subject} passed but clearing its per-domain TAP directory failed (${e?.message ?? e}) — .sandcastle/logs/gate-${wtBase}/ keeps the green run's logs.\n`);
  }
}

export function hasArgv(argv) {
  assert(argv == null || Array.isArray(argv), `hasArgv decided whether the gate declares a step by its argv, which arrived as ${typeof argv} — a gate carrying an argv that is neither a list nor absent is the caller's mis-parsed config, and reporting it as "no such step" hides it`);
  assert(argv == null || argv.every((a) => typeof a === "string"), `hasArgv found the gate declares a step whose argv is ${JSON.stringify(argv)}, and that argv is handed straight to the runner — a step that is not a list of arguments runs as a step the gate never declared`);
  return Array.isArray(argv) && argv.length > 0;
}

export async function prepareGateWorktree({ root, wt, gate, logPath, verifyLog = null, out = null }) {
  assert(typeof wt === "string" && wt.length > 0, `prepareGateWorktree installed the merged dependencies in the throwaway worktree at ${JSON.stringify(wt)}, and an empty path would install them wherever the runner's working directory happens to be, outside the tree the gate removes afterwards`);
  assert(typeof gate === "object", `prepareGateWorktree read the gate's dependency step out of ${typeof gate}, and the install it runs is the gate's own cache and bound — a gate that is not an object installs nothing and the suite then runs without its dependencies`);
  const kept = (refusal) => {
    assert(typeof refusal === "object", `the worktree's failure was carried onto the refusal of type ${typeof refusal} that the boundary prints, and keepGateLog appends the captured output to that refusal's repair — a refusal that is not an object is printed as its own text instead`);
    assert(typeof root === "string" && root.length > 0, `the captured gate output was copied into the tree at root for the operator to read after the worktree was removed, and a root of ${JSON.stringify(root)} would file it under a tree that never ran the gate`);
    return { refusal: keepGateLog({ root, wt, logPath, refusal, verifyLog }) };
  };
  const installed = await installMergedDeps({ wt, gate, logPath, root, out });
  if (installed) return kept(installed);
  return {};
}
