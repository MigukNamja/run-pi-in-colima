import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tailOf } from "./afksync-bounded.mjs";

export const STAGING_BRANCH = "afk/staging";

export const RECONCILE_MIN_GIT = "2.38";

export const SUITE_MIN_BASH = "4.2";

export const BASH_INSTALL_HINT =
  "install bash 4.2+: brew install bash (macOS ships 3.2 at /bin/bash; the tracer needs BASH_XTRACEFD)";

export const HOST_TOOL_LINE = /^[ \t]*FAIL[ \t]+\S+[ \t]+—[ \t]+the step cannot run here:[ \t]*(install [^\n]*)$/m;

export function readGateLog(logPath) {
  try {
    return readFileSync(logPath, "utf8");
  } catch {
    return "";
  }
}

export function hostToolGap(output) {
  const m = String(output ?? "").match(HOST_TOOL_LINE);
  return m ? m[1].trim() : null;
}

export function hostToolGapRefusal({ gap, logPath }) {
  return {
    kind: "capability",
    repair:
      `the whole-tree gate cannot run on this host — ${gap}. ` +
      `That is the host's toolchain, not the tree: installing it and re-running IS the repair (no session, no repair commit), and nothing lands until the host can test the tree.`,
    mergeErr: tailOf(logPath),
    detail: `host toolchain gap for the whole-tree gate: ${gap}`,
  };
}

export function git(args, cwd) {
  try {
    const r = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout: r, stderr: "" };
  } catch (e) {
    return { status: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? String(e?.message ?? e) };
  }
}

export function revOf(root, ref) {
  return (git(["rev-parse", ref], root).stdout || "").trim();
}

export function preflight(syncPath, root) {
  try {
    execFileSync("bash", [syncPath, "--preflight"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, stderr: "" };
  } catch (e) {
    return { ok: false, stderr: (e?.stderr ?? "").trim() || String(e?.message ?? e) };
  }
}

export function classifyMergeFailure(mergeStderr) {
  return /not possible to fast-forward|not a fast-forward/i.test(mergeStderr ?? "") ? "non-ff" : "unknown";
}

export function mergeBlockedLabel(kind) {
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
