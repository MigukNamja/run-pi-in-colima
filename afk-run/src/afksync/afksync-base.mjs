import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tailOf } from "./afksync-gatelog.mjs";

export const STAGING_BRANCH = "afk/staging";

export const RECONCILE_MIN_GIT = "2.38";

export const SUITE_MIN_BASH = "4.2";

export const BASH_INSTALL_HINT =
  "install bash 4.2+: brew install bash (macOS ships 3.2 at /bin/bash; the tracer needs BASH_XTRACEFD)";

export const HOST_TOOL_LINE = /^[ \t]*FAIL[ \t]+\S+[ \t]+—[ \t]+the step cannot run here:[ \t]*(install [^\n]*)$/m;

export function reuseLineOf({ name, reused, printed, claim }) {
  return ({ branch, pass }) => {
    assert(typeof pass.tip === "string", `${name} names the tip whose ${reused} is being reused, ${JSON.stringify(pass.tip)}, and the recorded pass carries no tip, so the run would claim a ${claim} for a tree it never tested`);
    assert(typeof pass.testedAt === "string" && pass.testedAt.length > 0, `${name} names when that tip was tested (${JSON.stringify(pass.testedAt)}), and a recorded pass with no time on it cannot be judged stale by the next boundary`);
    return (
      `==> The AFK run's sync reuses the recorded ${printed} for ${branch}.\n` +
      `==> The AFK run's sync: tip ${(pass.tip || "").slice(0, 12)}, tested ${pass.testedAt}.\n`
    );
  };
}

export function hostToolGap(output) {
  assert(typeof output === "string" || output == null, `hostToolGap matched ${JSON.stringify(output)} against the host toolchain gap line, and anything that is neither the captured run's text nor nothing at all would be searched as its stringified form, so a gap no run printed could route a real suite failure to the human`);
  const m = String(output ?? "").match(HOST_TOOL_LINE);
  const gap = m ? m[1].trim() : null;
  assert(gap === null || gap.startsWith("install "), `hostToolGap answered ${JSON.stringify(gap)} from the capture, and the capability refusal prints that text as the repair the human runs, so a hint that is not an install command would hand the human a repair naming nothing to install`);
  return gap;
}

export function hostToolGapRefusal({ gap, logPath }) {
  assert(typeof gap === "string" && gap.length > 0, `hostToolGapRefusal built the capability refusal's repair sentence out of ${JSON.stringify(gap)}, and a gap that is not the install hint the capture named would refuse the whole-tree gate with a blank repair`);
  assert(logPath === null || (typeof logPath === "string" && logPath.length > 0), `hostToolGapRefusal tailed ${JSON.stringify(logPath)} for the refusal's captured output, and a path that is neither the gate's capture nor nothing at all would print the tail of a file the run never wrote`);
  return {
    kind: "capability",
    repair:
      `the whole-tree gate cannot run on this host — ${gap}. ` +
      `That is the host's toolchain, not the tree: installing it and re-running IS the repair (no session, no repair commit), and nothing lands until the host can test the tree.`,
    mergeErr: tailOf(logPath),
    detail: `host toolchain gap for the whole-tree gate: ${gap}`,
  };
}

export function afksyncGit(args, cwd) {
  assert(Array.isArray(args) && args.length > 0, `git ran ${JSON.stringify(args)} as its argv, and an empty argv would leave git with no subcommand and report that as a failed step of the boundary`);
  assert(args.every((a) => typeof a === "string"), `git handed ${JSON.stringify(args)} straight to execFileSync, and a non-string argument would reach git as something other than the revision, path or flag the caller wrote`);
  try {
    const r = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout: r, stderr: "" };
  } catch (e) {
    return { status: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e?.message ?? e) };
  }
}

export function revOf(root, ref) {
  assert(typeof root === "string" && root.length > 0, `revOf resolved ${JSON.stringify(ref)} with git rev-parse at ${JSON.stringify(root)}, and a root that is not the tree names a revision of some other repository`);
  assert(typeof ref === "string" && ref.length > 0, `revOf asked git rev-parse for ${JSON.stringify(ref)}, and an empty revision names nothing, so the caller would read the empty answer as a branch that does not exist`);
  return (afksyncGit(["rev-parse", ref], root).stdout || "").trim();
}

export function preflight(syncPath, root) {
  assert(typeof syncPath === "string" && syncPath.length > 0, `preflight ran ${JSON.stringify(syncPath)} with --preflight, and the stderr of that run is the boundary's whole diagnosis when the sync refuses, so a path that is not the sync script would refuse on a script that never ran`);
  assert(typeof root === "string" && root.length > 0, `preflight ran the sync's preflight at ${JSON.stringify(root)}, and a root that is not the tree would preflight a directory the run is not judging`);
  try {
    execFileSync("bash", [syncPath, "--preflight"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, stderr: "" };
  } catch (e) {
    return { ok: false, stderr: (e?.stderr ?? "").trim() || String(e?.message ?? e) };
  }
}

export function classifyMergeFailure(mergeStderr) {
  assert(typeof mergeStderr === "string" || mergeStderr == null, `classifyMergeFailure read ${JSON.stringify(mergeStderr)} as the failed merge's stderr to decide whether main moved under the run, and anything that is neither the captured text nor nothing at all would be searched as its stringified form`);
  const kind = /not possible to fast-forward|not a fast-forward/i.test(mergeStderr ?? "") ? "non-ff" : "unknown";
  assert(kind !== "non-ff" || /fast-forward/i.test(String(mergeStderr ?? "")), `classifyMergeFailure called ${JSON.stringify(mergeStderr)} a fast-forward failure, and that verdict is what routes the stranded commits onto the gated rebase instead of the unrecognized-reason refusal, so it may only come from stderr that actually names a fast-forward refusal`);
  return kind;
}

export function mergeBlockedLabel(kind) {
  assert(typeof kind === "string", `mergeBlockedLabel routed the refusal kind ${JSON.stringify(kind)} onto a tracker label, and the switch only matches literal kinds — a kind that is not a string falls to the default and labels a refusal a session could repair as the human's`);
  assert(kind.length > 0, `mergeBlockedLabel was handed the refusal kind ${JSON.stringify(kind)}, and the merge-blocked bug's title carries that same value, so a blank kind would file a bug naming no refusal`);
  switch (kind) {
    case "non-ff":
    case "suite":
    case "deep":
    case "shape":
    case "hook":
    case "container":
    case "coverage":
    case "freeids":
      return "ready-for-agent";
    case "untraceable":
      return "ready-for-human";
    default:
      return "ready-for-human";
  }
}

export function mergeTreeRun({ root, base, branch }) {
  assert(typeof branch === "string" && branch !== "", `the read-only merge pre-check merges ${JSON.stringify(branch)} against ${JSON.stringify(base)} without naming either branch for a write`);
  const mt = afksyncGit(["merge-tree", "--write-tree", base, branch], root);
  assert(typeof mt.status === "number", `git merge-tree answered ${JSON.stringify(mt.status)} for ${branch} against ${base}, and only a clean tree, a conflict and a plumbing failure are the outcomes it has`);
  const tree = (mt.stdout || "").split("\n")[0].trim();
  assert(tree === "" || /^[0-9a-f]{7,40}$/.test(tree), `git merge-tree wrote the tree ${JSON.stringify(tree)} for ${branch}, and a tree that is not a sha would be committed as a candidate no branch holds`);
  return { status: mt.status, tree: tree || null, stdout: mt.stdout || "", stderr: mt.stderr || "" };
}
