import { readRunRecordOr, validRunId } from "./runs.mjs";
import { appendItem, replaceItem, readItems, readMemoryEntries, writeMemoryEntries } from "./promptbox-store.mjs";
import { readTaskBody, replyJson } from "./cockpit-http.mjs";
import { serveWorkspaceEvents } from "./cockpit-workspace-events.mjs";
import { attentionView, managerRecords, messageOf, questionsView, summaryOf } from "./cockpit-manager-view.mjs";

const ID = "([^/]+)";
const WORKSPACE = "/workspace";
const MEMORY_LIMITS = { entries: 40, bytes: 6144 };
const DECISIONS = { approve: "done", reject: "rejected", dismiss: "dismissed" };

const exact = (path) => (value) => (value === `${WORKSPACE}/${path}` ? {} : null);
const pattern = (source, names) => {
  const regex = new RegExp(`^${WORKSPACE}/${source}$`);
  return (value) => {
    const m = regex.exec(value);
    return m ? Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(m[i + 1])])) : null;
  };
};

export const MANAGER_ROUTES = [
  { method: "GET", kind: "workspace-managers", match: exact("managers") },
  { method: "GET", kind: "workspace-messages", match: pattern(`managers/${ID}/messages`, ["id"]) },
  { method: "POST", kind: "workspace-send", match: pattern(`managers/${ID}/messages`, ["id"]) },
  { method: "POST", kind: "workspace-decision", match: pattern(`managers/${ID}/actions/([^/]+)/decision`, ["id", "actionId"]) },
  { method: "GET", kind: "workspace-memory", match: pattern(`managers/${ID}/memory`, ["id"]) },
  { method: "PUT", kind: "workspace-memory-put", match: pattern(`managers/${ID}/memory/([a-z0-9][a-z0-9-]{0,63})`, ["id", "key"]) },
  { method: "DELETE", kind: "workspace-memory-delete", match: pattern(`managers/${ID}/memory/([a-z0-9][a-z0-9-]{0,63})`, ["id", "key"]) },
  { method: "GET", kind: "workspace-questions", match: exact("questions") },
  { method: "POST", kind: "workspace-answer", match: pattern("questions/([^/]+)/answer", ["key"]) },
  { method: "POST", kind: "workspace-dismiss", match: pattern("questions/([^/]+)/dismiss", ["key"]) },
  { method: "GET", kind: "workspace-attention", match: exact("attention") },
  { method: "GET", kind: "workspace-events", match: exact("events") },
];

export const isManagerKind = (kind) => kind.startsWith("workspace-");

const bad = (res, status, error) => replyJson(res, status, { error });

function recordFor(ctx, id) {
  return validRunId(id) ? readRunRecordOr(ctx.config.runsDir, id) : null;
}

function memoryBody(entries) {
  const usedBytes = Buffer.byteLength(JSON.stringify(entries));
  return { entries, limits: MEMORY_LIMITS, usedBytes };
}

function messagesPage(items, query) {
  const limit = Math.min(500, Math.max(1, Number(query.get("limit")) || 50));
  const before = query.get("before");
  let rows = items.map(messageOf);
  if (before !== null) rows = rows.filter((m) => m.seq < Number(before));
  if (query.get("pending") === "1") rows = rows.filter((m) => m.kind === "action" && m.status === "pending");
  if (query.get("kind") === "user") rows = rows.filter((m) => m.kind === "user");
  return { messages: rows.slice(-limit), hasMore: rows.length > limit };
}

async function sendMessage(req, res, ctx, record) {
  const body = await readTaskBody(req);
  if (!body || typeof body.text !== "string" || body.text.trim() === "") return bad(res, 400, "write a message");
  const key = typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined;
  const { item } = appendItem(ctx.config.runsDir, record.id, { kind: "chat", body: { role: "user", text: body.text.trim() }, idempotencyKey: key });
  ctx.managerTurn?.submit(body.text.trim(), record.id).catch(() => {});
  return replyJson(res, 200, { ok: true, message: messageOf(item), attachments: 0 });
}

function decide(res, ctx, record, actionId, body) {
  const status = DECISIONS[body?.decision];
  if (!status) return bad(res, 400, "decision must be approve, reject or dismiss");
  const item = readItems(ctx.config.runsDir, record.id).find((row) => row.id === actionId && row.kind === "action");
  if (!item) return bad(res, 404, `unknown action '${actionId}'`);
  if ((item.status ?? "pending") !== "pending") return bad(res, 409, `action is already ${item.status}`);
  const next = replaceItem(ctx.config.runsDir, record.id, { ...item, status });
  return replyJson(res, 200, { ok: true, action: messageOf(next) });
}

async function putMemory(req, res, ctx, record, key) {
  const body = await readTaskBody(req);
  const kinds = ["preference", "feedback", "decision", "pointer"];
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!kinds.includes(body?.kind) || text === "" || text.length > 280 || !["user", "manager"].includes(body?.source)) return bad(res, 400, "memory needs kind, text (≤280 characters) and source");
  const entry = { key, kind: body.kind, text, ...(body.why ? { why: String(body.why).slice(0, 200) } : {}), updatedAt: new Date().toISOString(), source: body.source };
  const others = readMemoryEntries(ctx.config.runsDir, record.id).filter((row) => row.key !== key);
  if (others.length >= MEMORY_LIMITS.entries) return bad(res, 409, "memory is full");
  const entries = writeMemoryEntries(ctx.config.runsDir, record.id, [...others, entry]);
  if (memoryBody(entries).usedBytes > MEMORY_LIMITS.bytes) {
    writeMemoryEntries(ctx.config.runsDir, record.id, others);
    return bad(res, 409, "memory is over its size budget");
  }
  return replyJson(res, 200, memoryBody(entries));
}

function settleQuestion(ctx, key, change) {
  const [kind, managerId, itemId] = key.split(":");
  const record = kind === "m" ? recordFor(ctx, managerId) : null;
  const item = record && readItems(ctx.config.runsDir, managerId).find((row) => row.id === itemId && row.kind === "question");
  if (!item) return null;
  replaceItem(ctx.config.runsDir, managerId, { ...item, ...change(new Date().toISOString()) });
  const view = questionsView(ctx.config.runsDir);
  return [...view.open, ...view.closed].find((row) => row.key === key);
}

async function answer(req, res, ctx, key) {
  const body = await readTaskBody(req);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (text === "") return bad(res, 400, "write an answer");
  const item = settleQuestion(ctx, key, (at) => ({ answer: text, answeredAt: at }));
  if (!item) return bad(res, 404, `unknown question '${key}'`);
  appendItem(ctx.config.runsDir, item.source.managerId, { kind: "chat", body: { role: "user", text } });
  ctx.managerTurn?.submit(text, item.source.managerId).catch(() => {});
  return replyJson(res, 200, { ok: true, item });
}

function dismiss(res, ctx, key) {
  const item = settleQuestion(ctx, key, (at) => ({ dismissedAt: at }));
  return item ? replyJson(res, 200, { ok: true, item }) : bad(res, 404, `unknown question '${key}'`);
}

const dirOf = (ctx) => ctx.config.runsDir;

const WORKSPACE_HANDLERS = {
  "workspace-managers": (req, res, ctx) => replyJson(res, 200, { managers: managerRecords(dirOf(ctx)).map((r) => summaryOf(dirOf(ctx), r)) }),
  "workspace-questions": (req, res, ctx) => replyJson(res, 200, questionsView(dirOf(ctx))),
  "workspace-attention": (req, res, ctx) => replyJson(res, 200, attentionView(dirOf(ctx))),
  "workspace-answer": (req, res, ctx, hit) => answer(req, res, ctx, hit.key),
  "workspace-dismiss": (req, res, ctx, hit) => dismiss(res, ctx, hit.key),
};

const MANAGER_HANDLERS = {
  "workspace-messages": (req, res, ctx, record, hit, url) => replyJson(res, 200, messagesPage(readItems(dirOf(ctx), record.id), url.searchParams)),
  "workspace-send": (req, res, ctx, record) => sendMessage(req, res, ctx, record),
  "workspace-decision": (req, res, ctx, record, hit) => readTaskBody(req).then((body) => decide(res, ctx, record, hit.actionId, body)),
  "workspace-memory": (req, res, ctx, record) => replyJson(res, 200, memoryBody(readMemoryEntries(dirOf(ctx), record.id))),
  "workspace-memory-put": (req, res, ctx, record, hit) => putMemory(req, res, ctx, record, hit.key),
  "workspace-memory-delete": (req, res, ctx, record, hit) => {
    const kept = readMemoryEntries(dirOf(ctx), record.id).filter((row) => row.key !== hit.key);
    return replyJson(res, 200, memoryBody(writeMemoryEntries(dirOf(ctx), record.id, kept)));
  },
};

export function answerManagerRoute(req, res, ctx, kind, hit, url) {
  const enabled = ctx.config.managersEnabled !== false;
  if (!enabled) return bad(res, 409, "managers are disabled on this steward");
  if (kind === "workspace-events") return serveWorkspaceEvents(res, ctx);
  if (WORKSPACE_HANDLERS[kind]) return WORKSPACE_HANDLERS[kind](req, res, ctx, hit);
  const record = recordFor(ctx, hit.id);
  if (!record) return bad(res, 404, `unknown manager '${hit.id}'`);
  return MANAGER_HANDLERS[kind](req, res, ctx, record, hit, url);
}
