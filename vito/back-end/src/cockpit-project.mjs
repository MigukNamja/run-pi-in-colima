import { existsSync, readdirSync } from "node:fs";
import { readRunRecordOr, RunRecordError, sortNewestFirst, titleOf, validRunId } from "./runs.mjs";
import { replyJson } from "./cockpit-http.mjs";

function attachmentNames(record) {
  const rows = Array.isArray(record.attachments) ? record.attachments : [];
  return rows
    .map((a) => (a && typeof a.name === "string" ? a.name : null))
    .filter((name) => name !== null);
}

function projectRun(record) {
  const body = {
    id: record.id,
    title: titleOf(record.task),
    task: record.task,
    workflow: "direct",
    runner: "pi",
    status: record.status,
    createdAt: record.createdAt,
    finishedAt: record.closedAt,
    tokensUsed: 0,
    archived: false,
    branch: record.branch,
    steps: [],
  };
  if (record.model) body.model = record.model;
  if (record.baseBranch) body.baseBranch = record.baseBranch;
  if (record.startedAt) body.startedAt = record.startedAt;
  if (record.closedAt) body.closedAt = record.closedAt;
  if (typeof record.worktree === "string") body.worktreePath = record.worktree;
  if (typeof record.container?.name === "string") body.container = { name: record.container.name };
  const names = attachmentNames(record);
  if (names.length > 0) body.taskImages = names;
  if (record.status === "failed" && record.exitReason) body.error = record.exitReason;
  return body;
}

export function answerRunRead(res, id, runsDir) {
  if (!validRunId(id)) return replyJson(res, 404, { error: "not found" });
  let record;
  try {
    record = readRunRecordOr(runsDir, id);
  } catch (e) {
    return replyJson(res, 500, { error: e instanceof RunRecordError ? e.message : String(e) });
  }
  if (!record) return replyJson(res, 404, { error: "not found" });
  return replyJson(res, 200, projectRun(record));
}

function listRecords(runsDir) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter(validRunId)
    .map((entry) => readRunRecordOr(runsDir, entry))
    .filter((record) => record !== null);
}

function answerList(res, runsDir, shape) {
  try {
    return replyJson(res, 200, shape(sortNewestFirst(listRecords(runsDir).map(projectRun))));
  } catch (e) {
    return replyJson(res, 500, { error: e instanceof RunRecordError ? e.message : String(e) });
  }
}

export function answerRunsList(res, runsDir, { yieldWhenEmpty = false } = {}) {
  if (yieldWhenEmpty && listRecords(runsDir).length === 0) return null;
  return answerList(res, runsDir, (rows) => rows);
}

export function answerRunsIndex(res, runsDir) {
  const shape = (rows) => ({
    runs: rows.map((r) => ({ projectId: "default", id: r.id, title: r.title, status: r.status, createdAt: r.createdAt, finishedAt: r.finishedAt, archived: false })),
    referenceStatuses: {},
    perProjectLimit: rows.length,
    truncated: [],
  });
  return answerList(res, runsDir, shape);
}
