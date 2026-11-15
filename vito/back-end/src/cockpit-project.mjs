import { readRunRecordOr, RunRecordError, titleOf, validRunId } from "./runs.mjs";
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
