import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { readRunRecordOr, titleOf, validRunId } from "./runs.mjs";
import { promptBoxDir, readItems } from "./promptbox-store.mjs";

const ACTION_TYPES = ["merge-pr", "enable-automation", "land-run", "add-job", "connector-call"];

export function managerRecords(runsDir) {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((id) => validRunId(id) && existsSync(promptBoxDir(runsDir, id)))
    .map((id) => readRunRecordOr(runsDir, id))
    .filter((record) => record !== null);
}

function textOf(body) {
  if (typeof body === "string") return body;
  if (body && typeof body.text === "string") return body.text;
  return JSON.stringify(body);
}

function isAction(body) {
  return Boolean(body) && typeof body === "object" && ACTION_TYPES.includes(body.action?.type);
}

export function isPendingAction(item) {
  return item.kind === "action" && isAction(item.body) && (item.status ?? "pending") === "pending";
}

export function isOpenQuestion(item) {
  return item.kind === "question" && item.answer === undefined && item.dismissedAt === undefined;
}

function askOf(item) {
  const body = item.body;
  if (body && Array.isArray(body.questions)) return body.questions;
  const question = body && typeof body.question === "string" ? body.question : textOf(body);
  const options = body && Array.isArray(body.options) ? body.options.map((label) => ({ label: String(label) })) : [];
  return [{ header: body?.header ?? "Question", question, options }];
}

export function messageOf(item) {
  const base = { id: item.id, seq: item.seq, at: item.createdAt };
  if (item.kind === "action" && isAction(item.body)) {
    return { ...base, kind: "action", action: item.body.action, reason: item.body.reason, status: item.status ?? "pending", ...(item.result ? { result: item.result } : {}) };
  }
  if (item.kind === "action") return { ...base, kind: "notice", text: textOf(item.body) };
  if (item.kind === "question") {
    const answered = item.answer === undefined ? {} : { askAnswer: item.answer };
    const closed = item.dismissedAt === undefined ? {} : { askClosed: { reason: "dismissed", at: item.dismissedAt } };
    const ask = { id: item.id, questions: askOf(item) };
    return { ...base, kind: "assistant", text: ask.questions[0].question, turn: "chat", streaming: false, commands: [], ask, ...answered, ...closed };
  }
  if (item.body?.role === "assistant") return { ...base, kind: "assistant", text: textOf(item.body), turn: "chat", streaming: false, commands: [] };
  return { ...base, kind: "user", text: textOf(item.body) };
}

export function summaryOf(runsDir, record) {
  const items = readItems(runsDir, record.id);
  const last = items.at(-1);
  return {
    id: record.id,
    name: titleOf(record.task),
    instructions: record.task,
    avatar: 0,
    projects: "all",
    cronMinutes: 0,
    jobs: [],
    status: record.status === "failed" ? "error" : "idle",
    connectedProjectIds: [],
    lastActivityAt: last?.createdAt,
    preview: last ? textOf(last.body).slice(0, 120) : undefined,
    unread: 0,
    important: 0,
    pendingActions: items.filter(isPendingAction).length,
    pendingQuestions: items.filter(isOpenQuestion).length,
    costUsd: 0,
    followedTasks: [],
    createdAt: record.createdAt,
    updatedAt: last?.createdAt ?? record.createdAt,
  };
}

export const questionKeyOf = (managerId, item) => `m:${managerId}:${item.id}`;

export function questionOf(record, item) {
  const closed = item.answer !== undefined
    ? { reason: "answered", at: item.answeredAt ?? item.createdAt, answer: item.answer }
    : item.dismissedAt !== undefined ? { reason: "dismissed", at: item.dismissedAt } : undefined;
  return {
    key: questionKeyOf(record.id, item),
    source: { kind: "manager", managerId: record.id, name: titleOf(record.task) },
    cardId: item.id,
    askedAt: item.createdAt,
    questions: askOf(item),
    older: false,
    ...(closed ? { closed } : {}),
  };
}

export function questionsView(runsDir) {
  const open = [];
  const closed = [];
  for (const record of managerRecords(runsDir)) {
    for (const item of readItems(runsDir, record.id).filter((row) => row.kind === "question")) {
      (isOpenQuestion(item) ? open : closed).push(questionOf(record, item));
    }
  }
  closed.sort((a, b) => b.closed.at.localeCompare(a.closed.at));
  return { open, closed: closed.slice(0, 50), counts: { live: open.length, older: 0 }, olderAfterDays: 0 };
}

function attentionItem(record, item) {
  const common = { since: item.createdAt, counted: true, managerId: record.id, managerName: titleOf(record.task) };
  if (isPendingAction(item)) {
    return { key: `approval:${record.id}:${item.id}`, kind: "approval", title: item.body.action.type, ...common, actionId: item.id };
  }
  if (!isOpenQuestion(item)) return null;
  const [first] = askOf(item);
  const options = !first.multiSelect && first.options.length > 0 ? { options: first.options.map((o) => o.label), header: first.header } : {};
  return { key: `question:${record.id}:${item.id}`, kind: "question", title: first.question, ...common, questionKey: questionKeyOf(record.id, item), ...options };
}

export function attentionView(runsDir) {
  const items = managerRecords(runsDir).flatMap((record) =>
    readItems(runsDir, record.id).map((item) => attentionItem(record, item)).filter((row) => row !== null));
  const counts = { total: items.length, question: 0, approval: 0, task: 0, review: 0, failed: 0, message: 0 };
  for (const item of items) counts[item.kind] += 1;
  const revision = createHash("sha1").update(items.map((item) => item.key).join("\n")).digest("hex").slice(0, 16);
  return { items, counts, revision };
}
