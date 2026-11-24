import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { StewardHttpError } from "./supervisor.mjs";
import { replyJson } from "./server-replies.mjs";
import { readRunRecordOr, validRunId } from "./runs.mjs";
import { readBody } from "./server-start.mjs";
import { LANDABLE, landRun } from "./land-run.mjs";
import { undoLanding } from "./land-undo.mjs";
import { postClarify } from "./clarify.mjs";
import { REVIEW_DECISIONS, decideReview } from "./review-packet.mjs";
import { overlapWarnings } from "./overlap.mjs";
import { appendItem, parseMessage } from "./promptbox-store.mjs";

export const MANAGER_ROUTE = /^\/api\/vito\/managers\/([^/]+)\/(tasks|task-message|task-cancel|task-retry|actions|say|propose-landing|clarify|decision)$/;

const LIVE = ["running", "waiting", "review"];
const RETRYABLE = ["failed", "cancelled"];

export function isManagerScoped(pathname) {
  const match = MANAGER_ROUTE.exec(pathname);
  return match !== null && match[2] !== "decision";
}

async function jsonBody(req, ctx) {
  const text = await readBody(req, ctx.config.bodyLimitChars);
  try {
    const parsed = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {}
  throw new StewardHttpError(400, "request body must be a JSON object");
}

function requireString(body, field) {
  const value = body[field];
  if (typeof value !== "string" || !value.trim()) throw new StewardHttpError(400, `'${field}' must be a non-empty string`);
  return value;
}

function optionalString(body, field) {
  if (body[field] === undefined || body[field] === null) return undefined;
  return requireString(body, field);
}

function targetRecord(ctx, body) {
  const taskId = requireString(body, "taskId");
  const record = validRunId(taskId) ? readRunRecordOr(ctx.config.runsDir, taskId) : null;
  if (record === null) throw new StewardHttpError(404, `unknown run '${taskId}'`);
  return record;
}

function appendSteer(ctx, record, message) {
  if (!LIVE.includes(record.status)) throw new StewardHttpError(409, `run ${record.id} is ${record.status} — only a live run can be steered`);
  const dir = join(ctx.config.runsDir, record.id);
  mkdirSync(dir, { recursive: true });
  const entry = { message, at: new Date().toISOString() };
  appendFileSync(join(dir, "steer.ndjson"), `${JSON.stringify(entry)}\n`);
  return entry;
}

function retry(ctx, record) {
  if (!RETRYABLE.includes(record.status)) throw new StewardHttpError(409, `run ${record.id} is ${record.status} — only a failed or cancelled run can be retried`);
  const request = record.request ?? {};
  return ctx.supervisor.start(record.task, { model: request.model ?? record.model ?? undefined, base: request.base ?? undefined, issue: request.issue, resumeOf: record.id });
}

function proposeLanding(res, ctx, managerId, record, body) {
  if (!LANDABLE.includes(record.status)) throw new StewardHttpError(409, `run ${record.id} is ${record.status} — only a finished run can be proposed for landing`);
  const action = { type: "land-run", taskId: record.id };
  const reason = optionalString(body, "reason");
  const { item, created } = appendItem(ctx.config.runsDir, managerId, { kind: "action", body: { action, ...(reason ? { reason } : {}) }, idempotencyKey: optionalString(body, "idempotencyKey") });
  return replyJson(res, created ? 201 : 200, item);
}

async function handleDecision(res, ctx, body) {
  const action = requireString(body, "action");
  if (action !== "land-run" && action !== "undo-land" && !REVIEW_DECISIONS.includes(action)) throw new StewardHttpError(400, "unknown decision action");
  const record = targetRecord(ctx, body);
  if (REVIEW_DECISIONS.includes(action)) return replyJson(res, 200, decideReview(ctx, record, action, body));
  if (action === "undo-land") return replyJson(res, 200, undoLanding(ctx, record));
  if (!LANDABLE.includes(record.status)) throw new StewardHttpError(409, `run ${record.id} is ${record.status} — only a finished run can be landed`);
  return replyJson(res, 200, await landRun(ctx, record, requireString(body, "reviewedSha")));
}

const MANAGER_OWN = {
  tasks: (res, ctx, managerId, body) => {
    const task = requireString(body, "task");
    const warnings = overlapWarnings(ctx.config.runsDir, task, { excludeId: managerId });
    const id = ctx.supervisor.start(task, { model: optionalString(body, "model"), base: optionalString(body, "base") });
    return replyJson(res, 202, warnings.length > 0 ? { id, warnings } : { id });
  },
  actions: (res, ctx, managerId, body) => {
    const { item, created } = appendItem(ctx.config.runsDir, managerId, parseMessage({ ...body, kind: "action" }));
    return replyJson(res, created ? 201 : 200, item);
  },
  clarify: (res, ctx, managerId, body) => replyJson(res, 201, postClarify(ctx.config.runsDir, managerId, body)),
  say: (res, ctx, managerId, body) => {
    const { item, created } = appendItem(ctx.config.runsDir, managerId, { kind: "chat", body: { role: "assistant", text: requireString(body, "text") }, idempotencyKey: optionalString(body, "idempotencyKey") });
    return replyJson(res, created ? 201 : 200, item);
  },
};

export async function handleManager(req, res, ctx, managerId, action) {
  if (!validRunId(managerId) || readRunRecordOr(ctx.config.runsDir, managerId) === null) {
    throw new StewardHttpError(404, `unknown run '${managerId}'`);
  }
  if (req.method !== "POST") throw new StewardHttpError(405, `method not allowed on manager ${action}`);
  if (action === "decision") {
    return handleDecision(res, ctx, await jsonBody(req, ctx));
  }
  const body = await jsonBody(req, ctx);
  const own = MANAGER_OWN[action];
  if (own) return own(res, ctx, managerId, body);
  const record = targetRecord(ctx, body);
  if (action === "propose-landing") return proposeLanding(res, ctx, managerId, record, body);
  if (action === "task-message") return replyJson(res, 202, { id: record.id, ...appendSteer(ctx, record, requireString(body, "message")) });
  if (action === "task-cancel") return replyJson(res, 202, { id: ctx.supervisor.cancel(record.id).id, status: "cancelling" });
  return replyJson(res, 202, { id: retry(ctx, record), retryOf: record.id });
}
