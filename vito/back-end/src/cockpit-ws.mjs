import { acceptKey, closeFrame, createFrameReader, isTerminalStatus, OP_CLOSE, OP_PING, OP_TEXT, parseRunTopic, pongFrame, runErrorFrame, runEventFrame, WsFrameError } from "./wsframes.mjs";
import { readRunRecordOr, RunRecordError, validRunId } from "./runs.mjs";

const WS_PATH = "/api/v1/ws";

const WS_PING_MS = 30_000;

export function cockpitUpgrade(req, socket, ctx) {
  if (!acceptsWebSocket(req, socket)) {
    socket.destroy();
    return;
  }
  serveRunSocket(socket, ctx);
}

function acceptsWebSocket(req, socket) {
  const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
  if (pathname !== WS_PATH) return false;
  const host = String(req.headers.host ?? "");
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return false;
  const key = req.headers["sec-websocket-key"];
  if (!key) return false;
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${acceptKey(String(key))}\r\n` +
      "\r\n",
  );
  return true;
}

function serveRunSocket(socket, ctx) {
  const conn = { socket, ctx, tails: new Map(), closed: false, ping: null, reader: createFrameReader(), writeFrame: null, close: null };
  conn.writeFrame = (frame) => {
    if (conn.closed) return;
    try {
      socket.write(frame);
    } catch {}
  };
  conn.close = () => closeRunSocket(conn);
  conn.ping = setInterval(() => {
    try {
      socket.write(Buffer.from([0x89, 0x00]));
    } catch {}
  }, WS_PING_MS);
  ctx.streams.add(conn.close);
  socket.on("data", (chunk) => absorbSocketChunk(conn, chunk));
  socket.on("close", conn.close);
  socket.on("error", conn.close);
}

function closeRunSocket(conn) {
  if (conn.closed) return;
  conn.closed = true;
  clearInterval(conn.ping);
  for (const timer of conn.tails.values()) clearInterval(timer);
  conn.tails.clear();
  conn.ctx.streams.delete(conn.close);
  conn.socket.destroy();
}

function absorbSocketChunk(conn, chunk) {
  let frames;
  try {
    frames = conn.reader.push(chunk);
  } catch (error) {
    if (!(error instanceof WsFrameError)) throw error;
    conn.close();
    return;
  }
  for (const frame of frames) {
    if (conn.closed) return;
    if (frame.opcode === OP_CLOSE) {
      conn.writeFrame(closeFrame());
      conn.close();
      return;
    }
    if (frame.opcode === OP_PING) conn.writeFrame(pongFrame(frame.payload));
    if (frame.opcode === OP_TEXT) routeSocketMessage(conn, socketMessageOf(frame.payload));
  }
}

function socketMessageOf(payload) {
  try {
    const message = JSON.parse(payload.toString("utf8"));
    return typeof message === "object" && message !== null ? message : null;
  } catch {
    return null;
  }
}

function routeSocketMessage(conn, message) {
  if (!message) return;
  if (message.type === "subscribe" && typeof message.topic === "string") {
    subscribeRunTopic(conn, message.topic);
    return;
  }
  if (message.type === "unsubscribe" && typeof message.topic === "string") stopTail(conn, message.topic);
}

function subscribeRunTopic(conn, topic) {
  const id = parseRunTopic(topic);
  if (id === null || !validRunId(id)) {
    conn.writeFrame(runErrorFrame(topic, `unknown topic '${topic}'`));
    return;
  }
  startTail(conn, topic, id);
}

function stopTail(conn, topic) {
  const timer = conn.tails.get(topic);
  if (!timer) return;
  clearInterval(timer);
  conn.tails.delete(topic);
}

function startTail(conn, topic, id) {
  if (conn.tails.has(topic)) return;
  const tail = { topic, id, last: null };
  const timer = setInterval(() => tickTail(conn, tail), conn.ctx.config.ssePollMs);
  timer.unref?.();
  conn.tails.set(topic, timer);
  tickTail(conn, tail);
}

function tickTail(conn, tail) {
  let record = null;
  try {
    record = readRunRecordOr(conn.ctx.config.runsDir, tail.id);
  } catch (error) {
    conn.writeFrame(runErrorFrame(tail.topic, error instanceof RunRecordError ? error.message : String(error)));
    stopTail(conn, tail.topic);
    return;
  }
  if (!record) {
    if (tail.last === null) conn.writeFrame(runErrorFrame(tail.topic, `unknown run '${tail.id}'`));
    stopTail(conn, tail.topic);
    return;
  }
  if (tail.last === null || record.status !== tail.last.status) {
    conn.writeFrame(runEventFrame(tail.topic, record));
    tail.last = { status: record.status, updatedAt: record.updatedAt ?? null };
  }
  if (isTerminalStatus(record.status)) stopTail(conn, tail.topic);
}
