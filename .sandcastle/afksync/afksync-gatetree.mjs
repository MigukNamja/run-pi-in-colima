import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afksyncGit, revOf } from "./afksync-base.mjs";
import { materializeGateCommit } from "./afksync-freshness.mjs";

export function addGateWorktree({ root, tree, branch, commit, wt, what }) {
  assert(typeof root === "string" && root.length > 0, `addGateWorktree checks the publishable tree out at root, and a root of ${JSON.stringify(root)} would run git in a directory that is not the tree the gate is meant to test`);
  assert(typeof wt === "string" && wt.length > 0, `addGateWorktree asked git to check out into ${JSON.stringify(wt)}, and an empty path would leave the throwaway worktree nowhere the caller later removes it from`);
  const resolved = materializeGateCommit({ root, tree, branch, commit });
  if (resolved.refusal) return { refusal: resolved.refusal };
  const add = afksyncGit(["worktree", "add", "--lock", "--detach", wt, resolved.sha], root);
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
  assert(typeof root === "string" && root.length > 0, `gateKeysFor resolves ${JSON.stringify(branch)} and HEAD with git rev-parse at root, and a root of ${JSON.stringify(root)} would key the whole-tree gate on a tree that is not this run's`);
  const keys = gateKeys || { tip: revOf(root, branch), head: revOf(root, "HEAD"), tree };
  assert(typeof keys === "object", `gateKeysFor hands ${JSON.stringify(gateKeys)} back as the gate's freshness keys, and suiteFreshPass reads .tip, .head and .tree off them to decide whether a recorded pass still applies`);
  return keys;
}

export function gateTempPaths(root, prefix) {
  assert(typeof root === "string" && root.length > 0, `gateTempPaths joins every path it returns onto root, and a root of ${JSON.stringify(root)} would put the throwaway worktree and its log in the launcher's working directory instead of the tree`);
  assert(typeof prefix === "string" && prefix.length > 0, `gateTempPaths names the worktree ${JSON.stringify(prefix)}-<pid>-<time>, which is the name removeGateWorktree later deletes, so an empty prefix names a throwaway no gate can attribute`);
  const wtBase = `${prefix}-${process.pid}-${Date.now().toString(36)}`;
  const wt = join(root, "tmp", wtBase);
  return { wtBase, wt, logPath: join(root, "tmp", `${wtBase}.log`), verifyLog: join(root, ".sandcastle", "logs", `gate-${wtBase}`, "verify-local.log") };
}

export function removeGateWorktree({ root, wt, logPath }) {
  assert(typeof root === "string" && root.length > 0, `removeGateWorktree runs git worktree remove at root, and a root of ${JSON.stringify(root)} would run it against a repository that is not the one holding the worktree`);
  assert(wt.startsWith(root), `removeGateWorktree deletes ${JSON.stringify(wt)} recursively once git has unregistered it, and a path outside ${JSON.stringify(root)} is a directory this runner did not create`);
  afksyncGit(["worktree", "remove", "--force", "--force", wt], root);
  rmSync(wt, { recursive: true, force: true });
  rmSync(logPath, { force: true });
}
