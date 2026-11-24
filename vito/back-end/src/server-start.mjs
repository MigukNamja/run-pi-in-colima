import { StewardHttpError } from "./supervisor.mjs";
import { replyJson } from "./server-replies.mjs";

export function readBody(req, limit) {
  return new Promise((resolvePromise, rejectPromise) => {
    const tooLarge = () => new StewardHttpError(413, `request body exceeds ${limit} bytes`);
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > limit) {
      rejectPromise(tooLarge());
      req.resume();
      return;
    }
    let size = 0;
    let settled = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        rejectPromise(tooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolvePromise(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (e) => {
      if (settled) return;
      settled = true;
      rejectPromise(e);
    });
  });
}

function optionalString(parsed, field) {
  const value = parsed?.[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new StewardHttpError(400, `'${field}' must be a non-empty string when given`);
  }
  return value;
}

function optionalAttachments(parsed) {
  const value = parsed?.attachments;
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((a) => typeof a !== "string" || !a.trim())) {
    throw new StewardHttpError(400, "'attachments' must be an array of file path strings when given");
  }
  return value;
}

function optionalIssue(parsed) {
  const value = parsed?.issue;
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 1) throw new StewardHttpError(400, "'issue' must be a positive integer when given");
  return value;
}

export async function handleStart(req, res, ctx) {
  const body = await readBody(req, ctx.config.bodyLimitChars);
  let parsed;
  try {
    parsed = body ? JSON.parse(body) : {};
  } catch {
    throw new StewardHttpError(400, "request body must be JSON with a non-empty 'task' string");
  }
  const task = parsed?.task;
  if (typeof task !== "string" || !task.trim()) {
    throw new StewardHttpError(400, "request body must be JSON with a non-empty 'task' string");
  }
  const model = optionalString(parsed, "model");
  const base = optionalString(parsed, "base");
  const attachments = optionalAttachments(parsed);
  const issue = optionalIssue(parsed);
  const id = ctx.supervisor.start(task, { model, base, attachments, issue });
  replyJson(res, 202, { id });
}
