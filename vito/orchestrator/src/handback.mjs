import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGit } from "./spawn-git.mjs";

const SAFE_CONFIG = ["-c", "core.hooksPath=/dev/null", "-c", "transfer.fsckObjects=true", "-c", "protocol.file.allow=always"];

export async function createRunClone({ repoRoot, dest }) {
  const template = mkdtempSync(join(tmpdir(), "vito-empty-template-"));
  try {
    await runGit(["clone", "--local", "--no-hardlinks", `--template=${template}`, repoRoot, dest], process.cwd());
  } finally {
    rmSync(template, { recursive: true, force: true });
  }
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
