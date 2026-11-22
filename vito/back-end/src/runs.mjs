import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { runRecordPath } from "../../orchestrator/src/run-record.mjs";

export const RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
export const REQUIRED_RECORD_FIELDS = ["id", "status", "task", "createdAt"];
export const TITLE_CAP = 80;

export class RunRecordError extends Error {}

export function validRunId(id) {
  return typeof id === "string" && RUN_ID_PATTERN.test(id);
}

export function readRunRecordOr(runsDir, id) {
  const file = runRecordPath(runsDir, id);
  if (!existsSync(file)) return null;
  let record;
  try {
    record = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new RunRecordError(`${file}: run record is not valid JSON (${e.message})`);
  }
  const missing = REQUIRED_RECORD_FIELDS.filter((field) => record?.[field] === undefined);
  if (missing.length > 0) {
    throw new RunRecordError(`${file}: run record is missing required field(s): ${missing.join(", ")}`);
  }
  return record;
}

export function titleOf(task, cap = TITLE_CAP) {
  const firstLine = String(task ?? "").split("\n", 1)[0].trim();
  if (firstLine.length <= cap) return firstLine;
  return `${firstLine.slice(0, cap - 1)}…`;
}

export function sortNewestFirst(rows) {
  return [...rows].sort((a, b) => {
    const byCreated = String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""));
    return byCreated !== 0 ? byCreated : String(b.id ?? "").localeCompare(String(a.id ?? ""));
  });
}

export function projectRow(record, controllable) {
  return {
    id: record.id,
    title: titleOf(record.task),
    task: record.task,
    status: record.status,
    createdAt: record.createdAt,
    startedAt: record.startedAt ?? null,
    closedAt: record.closedAt ?? null,
    exitReason: record.exitReason ?? null,
    branch: record.branch ?? null,
    worktree: record.worktree ?? null,
    controllable,
  };
}

function isControllable(controllableId, id) {
  return Array.isArray(controllableId) ? controllableId.includes(id) : controllableId === id;
}

function byQueueOrder(a, b) {
  return String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id));
}

export function listRunRows(runsDir, { controllableId = null } = {}) {
  if (!existsSync(runsDir)) return [];
  const rows = readdirSync(runsDir)
    .map((entry) => ({ entry, record: readRunRecordOr(runsDir, entry) }))
    .filter(({ record }) => record !== null)
    .map(({ entry, record }) => projectRow(record, isControllable(controllableId, entry)));
  const queued = rows.filter((row) => row.status === "queued" && !row.controllable).sort(byQueueOrder);
  queued.forEach((row, index) => {
    row.queuePosition = index + 1;
  });
  return sortNewestFirst(rows);
}

export function runDetailRow(runsDir, id, { controllableId = null } = {}) {
  const record = readRunRecordOr(runsDir, id);
  if (!record) return null;
  const stats = eventsStats(join(runsDir, id, "events.ndjson"));
  return {
    ...projectRow(record, isControllable(controllableId, id)),
    container: record.container ?? null,
    proxy: record.proxy ?? null,
    sessionId: record.sessionId ?? null,
    eventCount: stats.count,
    lastSeq: stats.lastSeq,
  };
}

const STATS_CHUNK = 1024 * 1024;
const STATS_TAIL = 8 * 1024 * 1024;

function countBytes(buffer, length) {
  let count = 0;
  let at = buffer.indexOf(10);
  while (at !== -1 && at < length) {
    count += 1;
    at = buffer.indexOf(10, at + 1);
  }
  return count;
}

function countChunkLines(fd, size) {
  const chunk = Buffer.alloc(STATS_CHUNK);
  let count = 0;
  let pos = 0;
  while (pos < size) {
    const read = readSync(fd, chunk, 0, Math.min(chunk.length, size - pos), pos);
    if (read <= 0) break;
    count += countBytes(chunk, read);
    pos += read;
  }
  return count;
}

function lastCompleteLine(text) {
  const complete = text.endsWith("\n") ? text.slice(0, -1) : text.slice(0, text.lastIndexOf("\n") + 1);
  return [...complete.split("\n")].reverse().find((line) => line !== "") ?? "";
}

function lastEventSeq(file, text) {
  const lastLine = lastCompleteLine(text);
  if (!lastLine) return 0;
  let frame;
  try {
    frame = JSON.parse(lastLine);
  } catch (e) {
    throw new RunRecordError(`${file}: corrupt last event line (${e.message})`);
  }
  const seq = Number(frame?.seq);
  if (!Number.isFinite(seq) || seq < 0) {
    throw new RunRecordError(`${file}: last event line has no usable seq`);
  }
  return seq;
}

export function eventsStats(file) {
  if (!existsSync(file)) return { count: 0, lastSeq: 0 };
  const size = statSync(file).size;
  if (size === 0) return { count: 0, lastSeq: 0 };
  const fd = openSync(file, "r");
  try {
    const count = countChunkLines(fd, size);
    const tailStart = Math.max(0, size - STATS_TAIL);
    const tail = Buffer.alloc(Math.min(STATS_TAIL, size - tailStart));
    readSync(fd, tail, 0, tail.length, tailStart);
    return { count, lastSeq: lastEventSeq(file, tail.toString("utf8")) };
  } finally {
    closeSync(fd);
  }
}
