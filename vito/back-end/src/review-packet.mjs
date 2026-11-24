import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { StewardHttpError } from "./supervisor.mjs";
import { LANDABLE } from "./land-run.mjs";
import { git, tryGit } from "./land-git.mjs";
import { appendItem } from "./promptbox-store.mjs";
import { readRunRecordOr } from "./runs.mjs";

export const REVIEW_DECISIONS = ["accept", "revise", "discard"];

function diffOf(root, branch) {
  if (!branch || tryGit(root, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]) === null) return { branch: branch ?? null, stat: "", patch: "" };
  return { branch, stat: tryGit(root, ["diff", "--stat", `main...${branch}`]) ?? "", patch: tryGit(root, ["diff", `main...${branch}`]) ?? "" };
}

export function reviewPacket(ctx, id) {
  const record = readRunRecordOr(ctx.config.runsDir, id);
  if (record === null) throw new StewardHttpError(404, `unknown run '${id}'`);
  if (!LANDABLE.includes(record.status)) throw new StewardHttpError(409, `run ${id} is ${record.status} — only a finished run has a review packet`);
  return {
    id,
    summary: record.summary ?? record.task,
    diff: diffOf(ctx.config.repoRoot, record.branch),
    gates: Array.isArray(record.gates) ? record.gates : [],
    assumptions: Array.isArray(record.assumptions) ? record.assumptions : [],
    decisions: REVIEW_DECISIONS,
  };
}

function writeRecord(ctx, record, patch) {
  writeFileSync(join(ctx.config.runsDir, record.id, "record.json"), JSON.stringify({ ...record, ...patch }));
}

function note(ctx, record, decision, extra = {}) {
  appendItem(ctx.config.runsDir, record.id, { kind: "action", body: { kind: "review-decision", decision, ...extra } });
}

function revise(ctx, record, feedback) {
  if (typeof feedback !== "string" || !feedback.trim()) throw new StewardHttpError(400, "'feedback' must be a non-empty string");
  const dir = join(ctx.config.runsDir, record.id);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "steer.ndjson"), `${JSON.stringify({ message: feedback, at: new Date().toISOString() })}\n`);
  writeRecord(ctx, record, { status: "running" });
  note(ctx, record, "revise", { feedback });
  return { id: record.id, decision: "revise", branch: record.branch ?? null };
}

function discard(ctx, record) {
  const root = ctx.config.repoRoot;
  if (record.worktree) tryGit(root, ["worktree", "remove", "--force", record.worktree]);
  if (record.branch && tryGit(root, ["rev-parse", "--verify", `refs/heads/${record.branch}`]) !== null) git(root, ["branch", "-D", record.branch]);
  if (record.worktree && resolve(record.worktree).startsWith(resolve(root) + sep)) rmSync(record.worktree, { recursive: true, force: true });
  tryGit(root, ["worktree", "prune"]);
  writeRecord(ctx, record, { status: "cancelled", branch: null, worktree: null });
  note(ctx, record, "discard");
  return { id: record.id, decision: "discard", discarded: record.branch ?? null };
}

export function decideReview(ctx, record, action, body) {
  if (!LANDABLE.includes(record.status)) throw new StewardHttpError(409, `run ${record.id} is ${record.status} — only a finished run can be decided`);
  if (action === "revise") return revise(ctx, record, body.feedback);
  if (action === "discard") return discard(ctx, record);
  note(ctx, record, "accept");
  return { id: record.id, decision: "accept" };
}
