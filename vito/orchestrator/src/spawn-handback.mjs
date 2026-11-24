import { join } from "node:path";
import { fetchRunBranch } from "./handback.mjs";

export const HANDBACK_DIR = "handback.git";

export async function recoverRunBranch({ sandbox, branch, runsDir, runId, out, fetchImpl = fetchRunBranch }) {
  if (!sandbox?.worktreePath) return null;
  const target = join(runsDir, runId, HANDBACK_DIR);
  try {
    const sha = await fetchImpl({ clonePath: sandbox.worktreePath, target, branch });
    out.write(`handback: ${branch} ${sha} -> ${target}\n`);
    return { target, sha };
  } catch (e) {
    out.write(`handback failed: ${e?.message ?? e}\n`);
    return null;
  }
}
