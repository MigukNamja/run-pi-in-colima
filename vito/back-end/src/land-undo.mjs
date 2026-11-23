import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StewardHttpError } from "./supervisor.mjs";
import { git, tryGit } from "./land-git.mjs";

function landingFile(runsDir, id) {
  return join(runsDir, id, "landing.json");
}

export function writeLanding(runsDir, id, landing) {
  mkdirSync(join(runsDir, id), { recursive: true });
  const tmp = `${landingFile(runsDir, id)}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...landing, at: new Date().toISOString() }));
  renameSync(tmp, landingFile(runsDir, id));
}

export function readLanding(runsDir, id) {
  const file = landingFile(runsDir, id);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function revertArgs(root, landing) {
  const parents = git(root, ["rev-list", "--parents", "-n", "1", landing.landed]).split(" ").length - 1;
  return parents > 1 ? ["revert", "--no-edit", "-m", "1", landing.landed] : ["revert", "--no-edit", `${landing.previous}..${landing.landed}`];
}

export function undoLanding(ctx, record) {
  const root = ctx.config.repoRoot;
  const landing = readLanding(ctx.config.runsDir, record.id);
  if (landing === null) throw new StewardHttpError(409, `run ${record.id} has no recorded landing to undo`);
  const branch = `undo/${record.id}`;
  if (tryGit(root, ["rev-parse", "--verify", `refs/heads/${branch}`]) !== null) throw new StewardHttpError(409, `${branch} already exists`);
  if (tryGit(root, ["merge-base", "--is-ancestor", landing.landed, "main"]) === null) throw new StewardHttpError(409, `${landing.landed.slice(0, 12)} is not on main`);
  const dir = join(root, "tmp", `undo-${record.id}`);
  mkdirSync(join(root, "tmp"), { recursive: true });
  git(root, ["worktree", "add", "-b", branch, dir, "main"]);
  try {
    try {
      git(dir, revertArgs(root, landing));
    } catch (e) {
      tryGit(dir, ["revert", "--abort"]);
      throw new StewardHttpError(409, `revert refused: ${e.message}`);
    }
    return { id: record.id, branch, base: git(root, ["rev-parse", "main"]), head: git(dir, ["rev-parse", "HEAD"]) };
  } catch (e) {
    tryGit(root, ["worktree", "remove", "--force", dir]);
    tryGit(root, ["branch", "-D", branch]);
    throw e;
  } finally {
    tryGit(root, ["worktree", "remove", "--force", dir]);
    rmSync(dir, { recursive: true, force: true });
    tryGit(root, ["worktree", "prune"]);
  }
}
