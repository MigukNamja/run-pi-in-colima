import {
  eventLine,
  mergeEvent,
  ownershipNote,
  resetKey,
  shouldStickToBottom,
  sortNewestFirst,
  statusClass,
  titleOf,
} from "/lib.mjs";

const POLL_MS = 3000;

const state = { runs: [], selectedId: null, seenSeq: 0, source: null, key: resetKey(null) };

const el = (id) => document.getElementById(id);

function showMessage(text, kind = "info") {
  const target = el("message");
  target.textContent = text;
  target.dataset.kind = kind;
}

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { "content-type": "application/json" }, ...options });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: text };
  }
  if (!res.ok) throw Object.assign(new Error(body?.error ?? `HTTP ${res.status}`), { status: res.status });
  return body;
}

function textNode(text) {
  const span = document.createElement("span");
  span.textContent = text;
  return span;
}

function statusChip(status) {
  const chip = document.createElement("span");
  chip.className = statusClass(status);
  chip.textContent = status;
  return chip;
}

function rowFor(row) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.id = row.id;
  button.className = row.id === state.selectedId ? "run-row selected" : "run-row";
  button.append(statusChip(row.status), textNode(titleOf(row.task ?? row.title)));
  item.append(button);
  return item;
}

function renderRuns() {
  el("runs").replaceChildren(...sortNewestFirst(state.runs).map(rowFor));
  el("empty").hidden = state.runs.length > 0;
}

function fact(label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value === null || value === undefined || value === "" ? "—" : String(value);
  return [dt, dd];
}

function renderDetail(row) {
  el("detail").hidden = false;
  el("detail-title").textContent = titleOf(row.task ?? row.title);
  el("facts").replaceChildren(
    ...fact("status", row.status),
    ...fact("created", row.createdAt),
    ...fact("started", row.startedAt),
    ...fact("closed", row.closedAt),
    ...fact("exit", row.exitReason),
    ...fact("branch", row.branch),
    ...fact("worktree", row.worktree),
    ...fact("events", row.eventCount),
  );
  const note = el("ownership");
  note.textContent = ownershipNote(row);
  note.hidden = note.textContent === "";
  el("cancel").hidden = !row.controllable;
  document.body.dataset.status = row.status;
}

function closeStream() {
  if (!state.source) return;
  state.source.close();
  state.source = null;
}

function appendEvent(event) {
  let frame;
  try {
    frame = JSON.parse(event.data);
  } catch {
    frame = { line: String(event.data) };
  }
  const next = mergeEvent({ seq: Number(event.lastEventId ?? frame?.seq), line: frame?.line }, state.seenSeq);
  if (!next.append) return;
  state.seenSeq = next.seenSeq;
  const pane = el("events");
  const stick = shouldStickToBottom(pane);
  pane.append(`${next.seenSeq} ${eventLine(frame)}\n`);
  if (stick) pane.scrollTop = pane.scrollHeight;
}

function openStream(id) {
  closeStream();
  state.key = resetKey(id);
  state.seenSeq = 0;
  el("events").textContent = "";
  const source = new EventSource(`/api/vito/runs/${encodeURIComponent(id)}/events`);
  state.source = source;
  source.onmessage = appendEvent;
  source.addEventListener("status", () => {
    showMessage("the run reached a terminal state");
    closeStream();
    void refresh();
  });
  source.onerror = () => showMessage("stream interrupted — the page retries with last event id " + state.seenSeq);
}

function renderSelection(row) {
  renderDetail(row);
  if (state.key !== resetKey(row.id)) openStream(row.id);
}

async function select(id) {
  state.selectedId = id;
  renderRuns();
  try {
    renderSelection(await api(`/api/vito/runs/${encodeURIComponent(id)}`));
  } catch (e) {
    showMessage(e.message, "error");
  }
}

async function startRun() {
  const task = el("task").value;
  if (!task.trim()) {
    showMessage("type a task first", "error");
    return;
  }
  el("start").disabled = true;
  try {
    const { id } = await api("/api/vito/runs", { method: "POST", body: JSON.stringify({ task }) });
    el("task").value = "";
    showMessage(`started ${id}`);
    await refresh();
    await select(id);
  } catch (e) {
    showMessage(e.status === 409 ? "a run is already live — cancel it or wait for it to finish" : e.message, "error");
  } finally {
    el("start").disabled = false;
  }
}

async function cancelRun() {
  if (!state.selectedId) return;
  try {
    await api(`/api/vito/runs/${encodeURIComponent(state.selectedId)}/cancel`, { method: "POST" });
    showMessage("cancel signalled — the record closes when the orchestrator tears down");
  } catch (e) {
    showMessage(e.status === 409 ? "this run is not owned by the running steward" : e.message, "error");
  }
}

async function refresh() {
  try {
    state.runs = await api("/api/vito/runs");
    renderRuns();
    const health = await api("/api/vito/health");
    el("steward").textContent = `steward: pid ${health.steward.pid} · ${health.activeRunId ? `live ${health.activeRunId}` : "idle"}`;
  } catch (e) {
    el("steward").textContent = "steward: not answering";
    showMessage(`the steward did not answer: ${e.message}`, "error");
  }
}

function selectedFrom(event) {
  return event.target.closest("button[data-id]")?.dataset.id ?? null;
}

function boot() {
  el("start").addEventListener("click", () => void startRun());
  el("cancel").addEventListener("click", () => void cancelRun());
  el("runs").addEventListener("click", (event) => {
    const id = selectedFrom(event);
    if (id) void select(id);
  });
  void refresh();
  setInterval(() => void refresh(), POLL_MS);
}

boot();
