import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const RUN_STATUSES = ["queued", "running", "waiting", "review", "done", "failed", "cancelled"];

export const TERMINAL_STATUSES = ["done", "failed", "cancelled"];

export const STATUS_TRANSITIONS = {
  queued: ["running", "failed", "cancelled"],
  running: ["waiting", "review", "done", "failed", "cancelled"],
  waiting: ["running", "review", "done", "failed", "cancelled"],
  review: ["running", "done", "failed", "cancelled"],
  done: [],
  failed: [],
  cancelled: [],
};

export class IllegalTransitionError extends Error {}

export class BranchClaimError extends Error {}

export function makeRunId(now = new Date(), rand = Math.random) {
  const pad = (n, w) => String(n).padStart(w, "0");
  const stamp = [
    String(now.getUTCFullYear()).padStart(4, "0"),
    pad(now.getUTCMonth() + 1, 2),
    pad(now.getUTCDate(), 2),
    "-",
    pad(now.getUTCHours(), 2),
    pad(now.getUTCMinutes(), 2),
    pad(now.getUTCSeconds(), 2),
  ].join("");
  const suffix = Math.floor(rand() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  return `${stamp}-${suffix}`;
}

export function branchForRun(runId) {
  return `vito/${runId}`;
}

export function containerNameForRun(runId) {
  return `vito-${runId}`;
}

export function createRunRecord({ runId, task, createdAt = new Date().toISOString(), baseBranch = null, baseCommit = null, attachments = [], model = null }) {
  return {
    id: runId,
    status: "queued",
    task,
    branch: branchForRun(runId),
    baseBranch,
    baseCommit,
    attachments,
    model,
    worktree: null,
    container: {
      name: containerNameForRun(runId),
      labels: {
        "vito.run-id": String(runId),
        "vito.task": String(task),
        "vito.created-at": String(createdAt),
      },
    },
    proxy: null,
    session: null,
    sessionId: null,
    exitCode: null,
    exitReason: null,
    createdAt,
    startedAt: null,
    closedAt: null,
    updatedAt: createdAt,
  };
}

export function runRecordPath(runsDir, runId) {
  return join(runsDir, runId, "record.json");
}

export function writeRunRecord(runsDir, record) {
  const dir = join(runsDir, record.id);
  mkdirSync(dir, { recursive: true });
  const file = runRecordPath(runsDir, record.id);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
  renameSync(tmp, file);
  return file;
}

export function readRunRecord(runsDir, runId) {
  return JSON.parse(readFileSync(runRecordPath(runsDir, runId), "utf8"));
}

export function transitionRunRecord(record, status, patch = {}) {
  if (!RUN_STATUSES.includes(status)) {
    throw new IllegalTransitionError(`unknown status '${status}' (vocabulary: ${RUN_STATUSES.join(", ")})`);
  }
  const allowed = STATUS_TRANSITIONS[record.status] ?? [];
  if (!allowed.includes(status)) {
    throw new IllegalTransitionError(
      `illegal transition ${record.status} → ${status} for run '${record.id}' (allowed: ${allowed.join(", ") || "none"})`,
    );
  }
  const now = new Date().toISOString();
  const next = { ...record, ...patch, status, updatedAt: now };
  if (status === "running" && !next.startedAt) {
    next.startedAt = now;
  }
  if (TERMINAL_STATUSES.includes(status) && !next.closedAt) {
    next.closedAt = now;
  }
  return next;
}

export function cancelIfLive(record, patch = {}) {
  if (TERMINAL_STATUSES.includes(record.status)) return record;
  return transitionRunRecord(record, "cancelled", patch);
}

export function listRunIds(runsDir) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir).filter((entry) => existsSync(runRecordPath(runsDir, entry)));
}

export function readRunRecords(runsDir) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((entry) => existsSync(runRecordPath(runsDir, entry)))
    .map((entry) => readRunRecord(runsDir, entry));
}

export function findRunByBranch(runsDir, branch) {
  return readRunRecords(runsDir).find((record) => record.branch === branch) ?? null;
}

export function claimBranch(runsDir, branch, { existsInRepo = false } = {}) {
  const existing = findRunByBranch(runsDir, branch);
  if (existing) {
    throw new BranchClaimError(
      `branch '${branch}' is already claimed by run '${existing.id}' (status ${existing.status}) — refusing to clobber`,
    );
  }
  if (existsInRepo) {
    throw new BranchClaimError(`branch '${branch}' already exists in the repo — refusing to claim it`);
  }
  return null;
}
