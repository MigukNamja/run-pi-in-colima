import { StewardHttpError } from "./supervisor.mjs";
import { replyJson } from "./server-replies.mjs";
import { readRunRecordOr, runDetailRow, validRunId } from "./runs.mjs";
import { handleStart } from "./server-start.mjs";
import { handleEvents } from "./server-sse.mjs";
import { notFound } from "./server-replies.mjs";

export function handleRunRoute(req, res, ctx, url, match) {
  const id = decodeURIComponent(match[1]);
  if (!validRunId(id)) return notFound(res, `unknown run '${id}'`);
  const action = match[2];
  if (action === "/cancel") return handleCancel(req, res, ctx, id);
  if (action === "/events") return handleEventsRoute(req, res, ctx, id, url);
  return handleRunRecord(req, res, ctx, id);
}

function handleCancel(req, res, ctx, id) {
  if (!cancelTargetExists(ctx, id)) {
    throw new StewardHttpError(404, ctx.supervisor.failureFor(id) ?? `unknown run '${id}'`);
  }
  if (req.method !== "POST") throw new StewardHttpError(405, "method not allowed on a run cancel");
  const result = ctx.supervisor.cancel(id);
  return replyJson(res, 202, { id: result.id, status: "cancelling" });
}

function handleEventsRoute(req, res, ctx, id, url) {
  if ((req.method ?? "GET") !== "GET") throw new StewardHttpError(405, "method not allowed on a run event stream");
  return handleEvents(req, res, ctx, id, url);
}

function handleRunRecord(req, res, ctx, id) {
  if ((req.method ?? "GET") !== "GET") throw new StewardHttpError(405, "method not allowed on a run record");
  const row = runDetailRow(ctx.config.runsDir, id, { controllableId: ctx.supervisor.activeRunIds ?? ctx.supervisor.activeRunId });
  if (!row) {
    throw new StewardHttpError(404, ctx.supervisor.failureFor(id) ?? `unknown run '${id}'`);
  }
  return replyJson(res, 200, row);
}

function cancelTargetExists(ctx, id) {
  if ((ctx.supervisor.activeRunIds ?? [ctx.supervisor.activeRunId]).includes(id)) return true;
  if (ctx.supervisor.failureFor(id)) return true;
  return readRunRecordOr(ctx.config.runsDir, id) !== null;
}
