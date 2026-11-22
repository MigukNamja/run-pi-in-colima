import { copyFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { createRunRecord, listRunIds, readRunRecord, TERMINAL_STATUSES, transitionRunRecord, writeRunRecord } from "./run-record.mjs";

export const MAX_CONCURRENT_RUNS = 3;

export const SLOT_RELEASING_STATUSES = ["waiting", "review"];

export const PENDING_DIR_NAME = "pending";

export function readRecordsTolerant(runsDir) {
  return listRunIds(runsDir).flatMap((id) => {
    try {
      return [readRunRecord(runsDir, id)];
    } catch {
      return [];
    }
  });
}

export function queueOrder(records) {
  return records
    .filter((record) => record.status === "queued")
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
}

export function holdsSlot(record) {
  return record.status === "running";
}

export function copyPendingAttachments(runsDir, runId, sources) {
  const dir = join(runsDir, runId, PENDING_DIR_NAME);
  mkdirSync(dir, { recursive: true });
  return sources.map((source, index) => {
    const target = join(dir, `${index}-${basename(source)}`);
    copyFileSync(source, target);
    return target;
  });
}

let lastEnqueueMs = 0;

function nextCreatedAt() {
  lastEnqueueMs = Math.max(Date.now(), lastEnqueueMs + 1);
  return new Date(lastEnqueueMs).toISOString();
}

export function enqueueRun(runsDir, { runId, task, model = null, base = null, attachments = [] }) {
  const record = {
    ...createRunRecord({ runId, task, model, createdAt: nextCreatedAt() }),
    request: { model, base, attachments },
  };
  writeRunRecord(runsDir, record);
  return record;
}

export function requestArgv(record) {
  const request = record.request ?? {};
  const argv = [];
  if (request.model) argv.push("--model", request.model);
  if (request.base) argv.push("--base", request.base);
  for (const attachment of request.attachments ?? []) argv.push("--attachment", attachment);
  return argv;
}

export function queuePositions(runsDir) {
  return new Map(queueOrder(readRecordsTolerant(runsDir)).map((record, index) => [record.id, index + 1]));
}

export function reconcileRuns(runsDir, { isOwned = () => false } = {}) {
  const interrupted = [];
  for (const record of readRecordsTolerant(runsDir)) {
    if (TERMINAL_STATUSES.includes(record.status) || record.status === "queued") continue;
    if (record.status !== "running" || isOwned(record.id)) continue;
    writeRunRecord(runsDir, transitionRunRecord(record, "failed", { exitReason: "interrupted: the steward restarted while this run was live" }));
    interrupted.push(record.id);
  }
  return interrupted;
}
