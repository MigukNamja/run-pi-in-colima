import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { StewardHttpError } from "./supervisor.mjs";
import { git, tryGit } from "./land-git.mjs";
import { writeLanding } from "./land-undo.mjs";

export const LANDABLE = ["review", "done", "completed"];
const DEFAULT_GATE = ["npm", "run", "gate"];

function runGate(cwd, command) {
  const [bin, ...args] = command;
  const result = spawnSync(bin, args, { cwd, encoding: "utf8" });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().split("\n").slice(-40).join("\n") };
}

function landOnce(ctx, record, reviewedSha) {
  const root = ctx.config.repoRoot;
  const head = record.branch ? tryGit(root, ["rev-parse", "--verify", `refs/heads/${record.branch}^{commit}`]) : null;
  if (head === null) throw new StewardHttpError(409, `run ${record.id} has no branch to land`);
  if (head !== reviewedSha) throw new StewardHttpError(409, `branch ${record.branch} moved since review (${head.slice(0, 12)} is not ${reviewedSha.slice(0, 12)})`);
  if (tryGit(root, ["symbolic-ref", "--short", "HEAD"]) !== "main") throw new StewardHttpError(409, "the repository root is not on main");
  const main = git(root, ["rev-parse", "main"]);
  const dir = join(root, "tmp", `land-${record.id}`);
  mkdirSync(join(root, "tmp"), { recursive: true });
  git(root, ["worktree", "add", "--detach", dir, main]);
  try {
    try {
      git(dir, ["merge", "--no-edit", reviewedSha]);
    } catch (e) {
      throw new StewardHttpError(409, `merge with main refused: ${e.message}`);
    }
    const gate = runGate(dir, ctx.config.landGate ?? DEFAULT_GATE);
    if (!gate.ok) throw new StewardHttpError(422, `gates refused the landing:\n${gate.output}`);
    const landed = git(dir, ["rev-parse", "HEAD"]);
    if (git(root, ["rev-parse", "main"]) !== main) throw new StewardHttpError(409, "main moved during landing");
    try {
      git(root, ["merge", "--ff-only", landed]);
    } catch (e) {
      throw new StewardHttpError(409, `main refused the landing: ${e.message}`);
    }
    return { id: record.id, landed, previous: main };
  } finally {
    tryGit(root, ["worktree", "remove", "--force", dir]);
    rmSync(dir, { recursive: true, force: true });
    execFileSync("git", ["worktree", "prune"], { cwd: root });
  }
}

let queue = Promise.resolve();

async function landAndRecord(ctx, record, reviewedSha, auto) {
  const landed = await landOnce(ctx, record, reviewedSha);
  writeLanding(ctx.config.runsDir, record.id, { landed: landed.landed, previous: landed.previous, auto });
  return landed;
}

export function landRun(ctx, record, reviewedSha, { auto = false } = {}) {
  const result = queue.then(() => landAndRecord(ctx, record, reviewedSha, auto));
  queue = result.catch(() => {});
  return result;
}
