import { existsSync } from "node:fs";
import { readRunRecord, runRecordPath, transitionRunRecord, writeRunRecord } from "../../orchestrator/src/run-record.mjs";
import { STDERR_CAPTURE_CHARS, tailChars } from "./supervisor-errors.mjs";

const TAIL_CHARS = 2000;

export function appendTail(live, chunk) {
  live.tail = `${live.tail ?? ""}${chunk}`.slice(-TAIL_CHARS);
  live.activityCount = (live.activityCount ?? 0) + 1;
}

export function statusOf(runsDir, id) {
  try {
    return readRunRecord(runsDir, id).status;
  } catch {
    return null;
  }
}

export function newLive(id, pid) {
  const live = { id, pid, startedAt: Date.now(), tail: "", cancelRequested: false, done: false, stderr: "", killTimer: null, resolveExit: null, exited: null };
  live.exited = new Promise((resolveExit) => {
    live.resolveExit = resolveExit;
  });
  return live;
}

export function wireChild(proc, live, { out, err, onExit }) {
  proc.stdout?.on("data", (chunk) => {
    out.write(chunk);
    appendTail(live, chunk.toString());
  });
  proc.stderr?.on("data", (chunk) => {
    err.write(chunk);
    appendTail(live, chunk.toString());
    if (live.stderr.length < STDERR_CAPTURE_CHARS) live.stderr += chunk.toString();
  });
  proc.on("error", (e) => onExit(null, null, e));
  proc.on("exit", (code, signal) => onExit(code, signal, null));
}

export function signalGroup(live, signal) {
  if (live.isStep) {
    if (!live.done) (signal === "SIGKILL" ? live.step?.kill : live.step?.stop)?.call(live.step);
    return;
  }
  if (live.done || live.pid === null || live.pid === undefined) return;
  try {
    process.kill(-live.pid, signal);
  } catch {
    try {
      process.kill(live.pid, signal);
    } catch {}
  }
}

export function reapChild(live, { runsDir, failures, err, onChildExit, clearLive }, code, signal, error) {
  if (live.done) return;
  live.done = true;
  if (live.killTimer) {
    clearTimeout(live.killTimer);
    live.killTimer = null;
  }
  clearLive();
  const recordWritten = existsSync(runRecordPath(runsDir, live.id)) && statusOf(runsDir, live.id) !== "queued";
  if (error || !recordWritten) {
    const reason = live.stderr.trim()
      || (error ? `orchestrator failed to start: ${error.message}` : `orchestrator exited with ${signal ?? code} before writing a record`);
    failures.set(live.id, tailChars(reason, STDERR_CAPTURE_CHARS));
    closeUnstartedRecord(runsDir, live.id, tailChars(reason, STDERR_CAPTURE_CHARS));
  }
  err.write(`steward: run ${live.id} exited (${signal ?? code})\n`);
  onChildExit?.(live.id);
  live.resolveExit?.();
}

function closeUnstartedRecord(runsDir, id, reason) {
  if (!existsSync(runRecordPath(runsDir, id))) return;
  if (statusOf(runsDir, id) !== "queued") return;
  const record = readRunRecord(runsDir, id);
  writeRunRecord(runsDir, transitionRunRecord(record, "failed", { exitReason: `failed to start: ${reason}` }));
}
