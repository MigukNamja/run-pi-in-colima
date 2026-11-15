import { execFile } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export function runGit(args, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile("git", args, { cwd }, (error, stdout, stderr) => {
      if (error) {
        rejectPromise(new Error(`git ${args.join(" ")} failed: ${stderr?.toString() || error.message}`));
      } else {
        resolvePromise(String(stdout));
      }
    });
  });
}

export async function branchExistsInRepo(repoRoot, branch) {
  try {
    await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repoRoot);
    return true;
  } catch {
    return false;
  }
}

async function revParseCommit(repoRoot, ref) {
  try {
    return (await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoRoot)).trim();
  } catch {
    return null;
  }
}

export class BaseBranchError extends Error {
  constructor(message) {
    super(message);
    this.name = "BaseBranchError";
  }
}

export async function resolveBaseBranch(repoRoot, requestedBase) {
  if (requestedBase !== undefined && requestedBase !== "") {
    const commit = await revParseCommit(repoRoot, requestedBase);
    if (commit === null) {
      throw new BaseBranchError(`base branch '${requestedBase}' does not exist — pass a branch or commit that resolves (git rev-parse --verify)`);
    }
    return { baseBranch: requestedBase, baseCommit: commit };
  }
  const name = (await runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot)).trim();
  if (name && name !== "HEAD") {
    const commit = await revParseCommit(repoRoot, `refs/heads/${name}`);
    if (commit === null) {
      throw new BaseBranchError(`the checked-out branch '${name}' has no commits — pass --base <branch>`);
    }
    return { baseBranch: name, baseCommit: commit };
  }
  return { baseBranch: null, baseCommit: await revParseHead(repoRoot) };
}

async function revParseHead(repoRoot) {
  try {
    return (await runGit(["rev-parse", "--verify", "--quiet", "HEAD"], repoRoot)).trim();
  } catch {
    throw new BaseBranchError("HEAD has no commits and no --base was given — pass --base <branch>");
  }
}

export function captureSessionFile(worktreePath, targetFile) {
  const dir = join(worktreePath, ".sandcastle", "pi-sessions");
  if (!existsSync(dir)) return null;
  let newest = null;
  let newestMtime = -1;
  for (const entry of readdirSync(dir)) {
    if (!entry.endsWith(".jsonl")) continue;
    const full = join(dir, entry);
    const mtime = statSync(full).mtimeMs;
    if (mtime > newestMtime) {
      newestMtime = mtime;
      newest = full;
    }
  }
  if (!newest) return null;
  copyFileSync(newest, targetFile);
  return targetFile;
}
