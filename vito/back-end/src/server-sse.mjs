import { TERMINAL_STATUSES } from "../../orchestrator/src/run-record.mjs";
import { join } from "node:path";
import { EventTailer, lastEventFrames, sseFrame, sseHeartbeat, sseStatus } from "./events.mjs";
import { StewardHttpError } from "./supervisor.mjs";
import { readRunRecordOr } from "./runs.mjs";

export function handleEvents(req, res, ctx, id, url) {
  const record = readRunRecordOr(ctx.config.runsDir, id);
  if (!record) {
    throw new StewardHttpError(404, ctx.supervisor.failureFor(id) ?? `unknown run '${id}'`);
  }
  const eventsFile = join(ctx.config.runsDir, id, "events.ndjson");
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const state = replayEvents(req, res, eventsFile, url);
  const tailer = new EventTailer(eventsFile);
  let timer = null;
  const cleanup = () => closeEventStream(res, ctx, state, timer, cleanup);
  timer = setInterval(() => tailEvents(tailer, res, ctx, id, state, cleanup), ctx.config.ssePollMs);
  timer.unref?.();
  res.on("close", cleanup);
  ctx.streams.add(cleanup);
  tailEvents(tailer, res, ctx, id, state, cleanup);
}

function requestedLastEventId(req, url) {
  const header = req.headers["last-event-id"];
  if (header !== undefined) return Number(String(header)) || 0;
  const query = url.searchParams.get("lastEventId");
  return query === null ? 0 : Number(query) || 0;
}

function replayEvents(req, res, eventsFile, url) {
  const lastEventId = requestedLastEventId(req, url);
  const replay = lastEventFrames(eventsFile).filter((frame) => frame.seq > lastEventId);
  const state = { lastSeq: Math.max(lastEventId, ...replay.map((frame) => frame.seq), 0), heartbeatAt: Date.now(), closed: false };
  for (const frame of replay) res.write(sseFrame(frame));
  return state;
}

function closeEventStream(res, ctx, state, timer, cleanup) {
  if (state.closed) return;
  state.closed = true;
  if (timer) clearInterval(timer);
  ctx.streams.delete(cleanup);
  if (res.writableEnded) return;
  try {
    res.end();
  } catch {}
}

function writeChunk(res, chunk) {
  try {
    res.write(chunk);
    return true;
  } catch {
    return false;
  }
}

function endQuietly(res, cleanup) {
  try {
    res.end();
  } catch {}
  cleanup();
}

function failStream(res, e, cleanup) {
  cleanup();
  if (res.destroyed) return;
  try {
    res.write(`event: error\ndata: ${JSON.stringify({ error: e?.message ?? String(e) })}\n\n`);
    res.end();
  } catch {}
}

function writeNewFrames(res, frames, state, cleanup) {
  for (const frame of frames) {
    if (frame.seq <= state.lastSeq) continue;
    state.lastSeq = frame.seq;
    if (!writeChunk(res, sseFrame(frame))) {
      cleanup();
      return false;
    }
    state.heartbeatAt = Date.now();
  }
  return true;
}

function endTerminalStream(res, status, cleanup) {
  writeChunk(res, sseStatus(status));
  try {
    res.end();
  } catch {}
  cleanup();
}

function maybeHeartbeat(res, ctx, state, cleanup) {
  if (Date.now() - state.heartbeatAt < ctx.config.sseHeartbeatMs) return;
  if (!writeChunk(res, sseHeartbeat())) return cleanup();
  state.heartbeatAt = Date.now();
}

function tailEvents(tailer, res, ctx, id, state, cleanup) {
  if (state.closed || res.destroyed) return cleanup();
  let frames = [];
  let live = null;
  try {
    frames = tailer.poll();
    live = readRunRecordOr(ctx.config.runsDir, id);
  } catch (e) {
    return failStream(res, e, cleanup);
  }
  if (!writeNewFrames(res, frames, state, cleanup)) return;
  if (!live) return endQuietly(res, cleanup);
  if (TERMINAL_STATUSES.includes(live.status)) return endTerminalStream(res, live.status, cleanup);
  maybeHeartbeat(res, ctx, state, cleanup);
}
