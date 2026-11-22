import { rmSync } from "node:fs";
import { join } from "node:path";
import { git, revOf } from "./afksync-base.mjs";
import { materializeGateCommit } from "./afksync-freshness.mjs";

export function addGateWorktree({ root, tree, branch, commit, wt, what }) {
  const resolved = materializeGateCommit({ root, tree, branch, commit });
  if (resolved.refusal) return { refusal: resolved.refusal };
  const add = git(["worktree", "add", "--lock", "--detach", wt, resolved.sha], root);
  if (add.status !== 0) {
    return {
      refusal: {
        kind: "plumbing",
        repair: `checking out the publishable tree into a throwaway worktree${what} failed — git's real output below; no merge was attempted.`,
        mergeErr: add.stderr,
        detail: add.stderr.trim(),
      },
    };
  }
  return {};
}

export function gateKeysFor({ root, tree, branch, gateKeys }) {
  if (gateKeys) return gateKeys;
  return { tip: revOf(root, branch), head: revOf(root, "HEAD"), tree };
}

export function gateTempPaths(root, prefix) {
  const wtBase = `${prefix}-${process.pid}-${Date.now().toString(36)}`;
  const wt = join(root, "tmp", wtBase);
  return { wtBase, wt, logPath: join(root, "tmp", `${wtBase}.log`), verifyLog: join(root, ".sandcastle", "logs", `gate-${wtBase}`, "verify-local.log") };
}

export function removeGateWorktree({ root, wt, logPath }) {
  git(["worktree", "remove", "--force", "--force", wt], root);
  rmSync(wt, { recursive: true, force: true });
  rmSync(logPath, { force: true });
}
