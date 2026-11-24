import { StewardHttpError } from "./supervisor.mjs";
import { replyJson } from "./server-replies.mjs";
import { readRunRecordOr, validRunId } from "./runs.mjs";
import { readBody } from "./server-start.mjs";
import { reviewPacket } from "./review-packet.mjs";
import { appendItem, parseMessage, readItems, readMemory, writeMemory } from "./promptbox-store.mjs";

async function jsonBody(req, ctx) {
  const text = await readBody(req, ctx.config.bodyLimitChars);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new StewardHttpError(400, "request body must be JSON");
  }
}

function allow(req, methods, what) {
  if (!methods.includes(req.method ?? "GET")) throw new StewardHttpError(405, `method not allowed on ${what}`);
}

export async function handlePromptBox(req, res, ctx, id, part) {
  const dir = ctx.config.runsDir;
  if (!validRunId(id)) throw new StewardHttpError(404, `unknown run '${id}'`);
  if (readRunRecordOr(dir, id) === null) throw new StewardHttpError(404, `unknown run '${id}'`);
  if (part === "/messages") {
    allow(req, ["GET", "POST"], "prompt box messages");
    if (req.method !== "POST") return replyJson(res, 200, { items: readItems(dir, id) });
    const { item, created } = appendItem(dir, id, parseMessage(await jsonBody(req, ctx)));
    return replyJson(res, created ? 201 : 200, item);
  }
  if (part === "/review") {
    allow(req, ["GET"], "the review packet");
    return replyJson(res, 200, reviewPacket(ctx, id));
  }
  if (part === "/memory") {
    allow(req, ["GET", "PUT"], "prompt box memory");
    if (req.method !== "PUT") return replyJson(res, 200, readMemory(dir, id));
    const parsed = await jsonBody(req, ctx);
    if (typeof parsed.memory !== "string") throw new StewardHttpError(400, "'memory' must be a string");
    return replyJson(res, 200, writeMemory(dir, id, parsed.memory));
  }
  allow(req, ["GET"], "the prompt box");
  return replyJson(res, 200, { items: readItems(dir, id), ...readMemory(dir, id) });
}
