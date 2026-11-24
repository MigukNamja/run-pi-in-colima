import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "./spawn-git.mjs";

const SAFE_CONFIG = ["-c", "core.hooksPath=/dev/null", "-c", "transfer.fsckObjects=true", "-c", "protocol.file.allow=always"];

export async function createRunClone({ repoRoot, dest, branch, base }) {
  const template = mkdtempSync(join(tmpdir(), "vito-empty-template-"));
  const detached = branch !== undefined;
  try {
    await runGit(["clone", "--local", "--no-hardlinks", ...(detached ? ["--no-checkout"] : []), `--template=${template}`, repoRoot, dest], process.cwd());
  } finally {
    rmSync(template, { recursive: true, force: true });
  }
  if (detached) {
    await runGit(["checkout", "--quiet", "-b", branch, base ?? "HEAD"], dest);
  }
  await runGit(["remote", "remove", "origin"], dest);
  return dest;
}

export async function ensureBareTarget(target) {
  mkdirSync(target, { recursive: true });
  await runGit(["init", "--bare", "--quiet", target], process.cwd());
  return target;
}

export async function fetchRunBranch({ clonePath, target, branch }) {
  await ensureBareTarget(target);
  const ref = `refs/heads/${branch}`;
  await runGit([...SAFE_CONFIG, "fetch", "--no-tags", "--quiet", `file://${clonePath}`, `+${ref}:${ref}`], target);
  return (await runGit(["rev-parse", "--verify", `${ref}^{commit}`], target)).trim();
}
