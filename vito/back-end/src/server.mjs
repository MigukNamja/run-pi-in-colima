import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { TERMINAL_STATUSES } from "../../orchestrator/src/run-record.mjs";
import { createCockpit } from "./cockpit.mjs";
import { listRunRows, readRunRecordOr, runDetailRow, validRunId } from "./runs.mjs";
import { StewardHttpError, Supervisor } from "./supervisor.mjs";
import { EventTailer, lastEventFrames, sseFrame, sseHeartbeat, sseStatus } from "./events.mjs";

export function stewardConfig(options = {}) {
  const repoRoot = options.repoRoot ?? resolve(import.meta.dirname, "..", "..", "..");
  const fallback = (key, value) => options[key] ?? value;
  return {
    repoRoot,
    runsDir: fallback("runsDir", join(repoRoot, "vito", "orchestrator", ".runs")),
    spawnOnePath: fallback("spawnOnePath", join(repoRoot, "vito", "orchestrator", "spawn-one.mjs")),
    modelsStorePath: fallback("modelsStorePath", join(repoRoot, ".sandcastle", "models.json")),
    fixturesDir: fallback("fixturesDir", join(repoRoot, "vito", "front-end", "server", "fixtures")),
    unmatchedLog: fallback("unmatchedLog", process.env.VITO_STEWARD_UNMATCHED_LOG ?? null),
    host: fallback("host", "127.0.0.1"),
    port: fallback("port", Number(process.env.VITO_STEWARD_PORT ?? 4400)),
    ssePollMs: fallback("ssePollMs", 400),
    sseHeartbeatMs: fallback("sseHeartbeatMs", 15000),
    bodyLimitChars: fallback("bodyLimitChars", 64 * 1024),
  };
}

export function createSteward(options = {}) {
  const config = stewardConfig(options);
  const supervisor = options.supervisor
    ?? new Supervisor({
      runsDir: config.runsDir,
      spawnOnePath: config.spawnOnePath,
      repoRoot: config.repoRoot,
    });
  const streams = new Set();
  const ctx = { config, supervisor, streams, startedAt: new Date().toISOString(), closed: false };
  const cockpit = createCockpit({ config, supervisor, streams, startedAt: ctx.startedAt, unmatchedLog: config.unmatchedLog });
  const server = createServer((req, res) => {
    handleRequest(req, res, ctx, cockpit).catch((e) => failRequest(res, e));
  });
  server.on("upgrade", (req, socket) => cockpit.upgrade(req, socket));
  ctx.server = server;
  const close = async () => {
    if (ctx.closed) return;
    ctx.closed = true;
    for (const cleanup of [...streams]) cleanup();
    cockpit.dispose();
    await supervisor.dispose();
    const closed = new Promise((resolveClose) => server.close(resolveClose));
    server.closeAllConnections?.();
    await closed;
  };
  return {
    server,
    config,
    supervisor,
    close,
    listen: () =>
      new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        server.listen(config.port, config.host, () => resolveListen({ port: server.address().port, host: config.host }));
      }),
  };
}

function replyJson(res, status, body) {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function failRequest(res, e) {
  const status = e instanceof StewardHttpError ? e.status : validStatus(e?.status);
  if (res.headersSent) {
    try {
      res.end();
    } catch {}
    return;
  }
  replyJson(res, status, { error: e?.message ?? String(e) });
}

function validStatus(candidate) {
  return Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 500;
}

const ALLOWED_HOSTS = [/^127\.0\.0\.1(?::\d+)?$/, /^localhost(?::\d+)?$/];

function rejectForeignHost(req) {
  const host = String(req.headers.host ?? "");
  if (!ALLOWED_HOSTS.some((pattern) => pattern.test(host))) {
    throw new StewardHttpError(403, `host '${host || "(none)"}' is not the steward's loopback origin`);
  }
}

const ALLOWED_ORIGINS = [/^https?:\/\/127\.0\.0\.1(?::\d+)?$/, /^https?:\/\/localhost(?::\d+)?$/];

function rejectCrossOriginMutation(req) {
  if (req.method !== "POST") return;
  const origin = req.headers.origin;
  if (origin === undefined) return;
  if (!ALLOWED_ORIGINS.some((pattern) => pattern.test(String(origin)))) {
    throw new StewardHttpError(403, `origin '${origin}' is not allowed for mutations`);
  }
}

async function handleRequest(req, res, ctx, cockpit) {
  rejectForeignHost(req);
  rejectCrossOriginMutation(req);
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const pathname = url.pathname;
  if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) {
    return cockpit.request(req, res, url);
  }
  if (pathname.startsWith("/api/vito/")) {
    return apiRequest(req, res, ctx, url);
  }
  return notFound(res, pathname === "/" ? "no page is served here — the Vito cockpit is at http://127.0.0.1:5173/" : `no steward surface at '${pathname}'`);
}

function notFound(res, message) {
  throw new StewardHttpError(404, message);
}

const RUN_ROUTE = /^\/api\/vito\/runs\/([^/]+)(\/cancel|\/events)?$/;

async function apiRequest(req, res, ctx, url) {
  const { pathname } = url;
  if (pathname === "/api/vito/health") return handleHealth(req, res, ctx);
  if (pathname === "/api/vito/runs") return handleRuns(req, res, ctx);
  const match = RUN_ROUTE.exec(pathname);
  if (!match) return notFound(res, `no steward surface at '${pathname}'`);
  return handleRunRoute(req, res, ctx, url, match);
}

function handleHealth(req, res, ctx) {
  if (req.method !== "GET") throw new StewardHttpError(405, "method not allowed on /api/vito/health");
  return replyJson(res, 200, {
    ok: true,
    runsDir: ctx.config.runsDir,
    steward: { pid: process.pid, since: ctx.startedAt },
    activeRunId: ctx.supervisor.activeRunId,
  });
}

function handleRuns(req, res, ctx) {
  const method = req.method ?? "GET";
  if (method === "GET") return replyJson(res, 200, listRunRows(ctx.config.runsDir, { controllableId: ctx.supervisor.activeRunId }));
  if (method === "POST") return handleStart(req, res, ctx);
  throw new StewardHttpError(405, "method not allowed on /api/vito/runs");
}

function handleRunRoute(req, res, ctx, url, match) {
  const id = decodeURIComponent(match[1]);
  if (!validRunId(id)) return notFound(res, `unknown run '${id}'`);
  const action = match[2];
  if (action === "/cancel") return handleCancel(req, res, ctx, id);
  if (action === "/events") return handleEventsRoute(req, res, ctx, id, url);
  return handleRunRecord(req, res, ctx, id);
}

function handleCancel(req, res, ctx, id) {
  if (!cancelTargetExists(ctx, id)) {
    throw new StewardHttpError(404, ctx.supervisor.failureFor(id) ?? `unknown run '${id}'`);
  }
  if (req.method !== "POST") throw new StewardHttpError(405, "method not allowed on a run cancel");
  const result = ctx.supervisor.cancel(id);
  return replyJson(res, 202, { id: result.id, status: "cancelling" });
}

function handleEventsRoute(req, res, ctx, id, url) {
  if ((req.method ?? "GET") !== "GET") throw new StewardHttpError(405, "method not allowed on a run event stream");
  return handleEvents(req, res, ctx, id, url);
}

function handleRunRecord(req, res, ctx, id) {
  if ((req.method ?? "GET") !== "GET") throw new StewardHttpError(405, "method not allowed on a run record");
  const row = runDetailRow(ctx.config.runsDir, id, { controllableId: ctx.supervisor.activeRunId });
  if (!row) {
    throw new StewardHttpError(404, ctx.supervisor.failureFor(id) ?? `unknown run '${id}'`);
  }
  return replyJson(res, 200, row);
}

function readBody(req, limit) {
  return new Promise((resolvePromise, rejectPromise) => {
    const tooLarge = () => new StewardHttpError(413, `request body exceeds ${limit} bytes`);
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > limit) {
      rejectPromise(tooLarge());
      req.resume();
      return;
    }
    let size = 0;
    let settled = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        rejectPromise(tooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolvePromise(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (e) => {
      if (settled) return;
      settled = true;
      rejectPromise(e);
    });
  });
}

function optionalString(parsed, field) {
  const value = parsed?.[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new StewardHttpError(400, `'${field}' must be a non-empty string when given`);
  }
  return value;
}

function optionalAttachments(parsed) {
  const value = parsed?.attachments;
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((a) => typeof a !== "string" || !a.trim())) {
    throw new StewardHttpError(400, "'attachments' must be an array of file path strings when given");
  }
  return value;
}

async function handleStart(req, res, ctx) {
  const body = await readBody(req, ctx.config.bodyLimitChars);
  let parsed;
  try {
    parsed = body ? JSON.parse(body) : {};
  } catch {
    throw new StewardHttpError(400, "request body must be JSON with a non-empty 'task' string");
  }
  const task = parsed?.task;
  if (typeof task !== "string" || !task.trim()) {
    throw new StewardHttpError(400, "request body must be JSON with a non-empty 'task' string");
  }
  const model = optionalString(parsed, "model");
  const base = optionalString(parsed, "base");
  const attachments = optionalAttachments(parsed);
  const id = ctx.supervisor.start(task, { model, base, attachments });
  replyJson(res, 202, { id });
}

function cancelTargetExists(ctx, id) {
  if (ctx.supervisor.activeRunId === id) return true;
  if (ctx.supervisor.failureFor(id)) return true;
  return readRunRecordOr(ctx.config.runsDir, id) !== null;
}

function requestedLastEventId(req, url) {
  const header = req.headers["last-event-id"];
  if (header !== undefined) return Number(String(header)) || 0;
  const query = url.searchParams.get("lastEventId");
  return query === null ? 0 : Number(query) || 0;
}

function handleEvents(req, res, ctx, id, url) {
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

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (invokedDirectly) {
  const steward = createSteward();
  const bound = await steward.listen();
  process.stdout.write(`vito steward: http://${steward.config.host}:${bound.port}/ — api /api/vito + /api/v1 — runs ${steward.config.runsDir}\n`);
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void steward.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
