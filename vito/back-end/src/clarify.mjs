import { randomUUID } from "node:crypto";
import { StewardHttpError } from "./supervisor.mjs";
import { appendItem, readItems } from "./promptbox-store.mjs";

const MAX_QUESTIONS = 5;
const ACCEPT = /^\s*(y|yes|yep|ok|okay|sure|go|accept)\s*[.!]?\s*$/i;

export function isAccept(text) {
  return ACCEPT.test(text);
}

function parseQuestions(body) {
  const list = body.questions;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_QUESTIONS) {
    throw new StewardHttpError(400, `'questions' must hold 1 to ${MAX_QUESTIONS} entries`);
  }
  return list.map((entry) => {
    const ok = entry && typeof entry.question === "string" && entry.question.trim() && typeof entry.default === "string" && entry.default.trim();
    if (!ok) throw new StewardHttpError(400, "each question needs a non-empty 'question' and 'default'");
    return { question: entry.question, default: entry.default };
  });
}

function unansweredBatch(items) {
  const lastQuestion = items.findLastIndex((i) => i.kind === "question" && i.body?.batchId);
  if (lastQuestion < 0) return false;
  return !items.slice(lastQuestion + 1).some((i) => i.kind === "chat" && i.body?.role !== "assistant");
}

export function postClarify(runsDir, managerId, body) {
  const questions = parseQuestions(body);
  if (unansweredBatch(readItems(runsDir, managerId))) throw new StewardHttpError(409, "a clarify batch is already waiting for an answer — one round only");
  const batchId = randomUUID();
  const items = questions.map((q, index) => appendItem(runsDir, managerId, { kind: "question", body: { q: q.question, default: q.default, batchId, index, of: questions.length } }).item);
  return { batchId, items };
}

export function applyDefaults(task, questions, reply) {
  const lines = questions.map((q) => `- ${q.question} ${q.default}`);
  const note = isAccept(reply) ? "" : `\n\nUser reply (overrides the defaults where it conflicts):\n${reply}`;
  return `${task}\n\nClarified with defaults:\n${lines.join("\n")}${note}`;
}
