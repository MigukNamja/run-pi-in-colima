export const TITLE_CAP = 80;

export const RUN_STATUSES = ["queued", "running", "waiting", "review", "done", "failed", "cancelled"];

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

export function mergeEvent(frame, seenSeq) {
  const seq = Number(frame?.seq);
  if (!Number.isFinite(seq) || seq <= seenSeq) return { append: false, seenSeq };
  return { append: true, seenSeq: seq };
}

export function resetKey(runId) {
  return runId ? `run:${runId}` : "no-run";
}

export const TERMINAL_STATUSES = ["done", "failed", "cancelled"];

export function statusClass(status) {
  return RUN_STATUSES.includes(status) ? `status status-${status}` : "status status-unknown";
}

export function ownershipNote(row) {
  if (row?.controllable) return "";
  if (TERMINAL_STATUSES.includes(row?.status)) return "";
  return "not owned by this steward — no live child to cancel (started by the CLI, by an earlier steward, or killed before it could close)";
}

export function eventLine(frame) {
  const line = frame?.line;
  if (typeof line === "string") return line;
  return JSON.stringify(frame ?? {});
}

export function shouldStickToBottom(pane) {
  const distance = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
  return distance <= 40;
}
