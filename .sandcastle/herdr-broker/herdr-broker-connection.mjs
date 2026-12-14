import assert from "node:assert/strict";

export const PRE_AUTH_TIMEOUT_MS = 5000;

function overflow(ctx, client) {
  assert(ctx.maxBufferBytes > 0, `overflow reports the ${ctx.maxBufferBytes} byte cap, and a budget of zero or less would refuse every connection before its first frame`);
  assert(typeof ctx.rejectAndClose === "function", `overflow closes through ${typeof ctx.rejectAndClose}, and attachAuth wires that method before the listener starts`);
  ctx.log(`REJECTED connection: inbound buffer cap (${ctx.maxBufferBytes} bytes) — closing`);
  ctx.rejectAndClose(client, "cap", "inbound_overflow", `inbound buffer exceeds ${ctx.maxBufferBytes} bytes`);
}

function dispatch(ctx, client, state, line) {
  assert(typeof state.authed === "boolean", `dispatch branches on authed=${state.authed}, and onConnection opens every connection unauthenticated`);
  if (!state.authed) {
    if (!ctx.handleHello(line, client)) return false;
    state.authed = true;
    clearTimeout(state.deadline);
    return true;
  }
  state.frames += 1;
  assert(Number.isInteger(state.frames), `dispatch counted frame ${state.frames}, and the per-connection cap compares this counter against its budget`);
  if (state.frames > ctx.maxFramesPerConnection) {
    ctx.log(`REJECTED frame ${state.frames}: per-connection cap (${ctx.maxFramesPerConnection}) — closing`);
    state.refused = true;
    ctx.rejectAndClose(client, "cap", "cap_exceeded");
    return false;
  }
  void ctx.handleRequest(line, client, state.frames);
  return true;
}

function handleChunk(ctx, client, state, chunk) {
  assert(Buffer.isBuffer(state.buf), `handleChunk appends to a ${typeof state.buf} buffer, and onConnection opens it as Buffer.alloc(0) — a string buffer decodes before framing, which is what lost multi-byte characters straddling a chunk boundary`);
  if (state.refused) return;
  if (state.buf.length + chunk.length > ctx.maxBufferBytes) {
    state.refused = true;
    overflow(ctx, client);
    return;
  }
  state.buf = Buffer.concat([state.buf, chunk]);
  let consumed = 0;
  while (consumed < state.buf.length) {
    const nl = state.buf.indexOf(0x0A, consumed);
    if (nl < 0) break;
    const line = state.buf.toString("utf8", consumed, nl);
    consumed = nl + 1;
    if (line.trim() && !dispatch(ctx, client, state, line)) {
      state.buf = state.buf.subarray(consumed);
      return;
    }
  }
  state.buf = state.buf.subarray(consumed);
  assert(state.frames <= ctx.maxFramesPerConnection || state.refused, `handleChunk ended with ${state.frames} frames against a cap of ${ctx.maxFramesPerConnection}, and only a refused connection may run past it`);
}

function onConnection(ctx, client) {
  assert(ctx.connections instanceof Set, `onConnection tracks ${ctx.connections.size} live connections in a ${typeof ctx.connections}, and the broker context arms it as a Set so delete removes by socket identity`);
  if (ctx.connections.size >= ctx.maxConnections) {
    ctx.log(`REJECTED connection: concurrent-connection cap (${ctx.maxConnections})`);
    ctx.rejectAndClose(client, "cap", "cap_exceeded", `concurrent-connection cap (${ctx.maxConnections})`);
    return;
  }
  ctx.connections.add(client);
  assert(ctx.connections.has(client), `onConnection tracks the accepted socket in the ${ctx.connections.size}-of-${ctx.maxConnections} set, and the close handler removes by this very socket object`);
  client.on("close", () => ctx.connections.delete(client));
  client.on("error", () => {
  });
  const state = { buf: Buffer.alloc(0), frames: 0, authed: false, refused: false };
  state.deadline = setTimeout(() => {
    if (state.authed) return;
    ctx.log(`REJECTED connection: unauthenticated past the ${PRE_AUTH_TIMEOUT_MS} ms pre-auth deadline — closing`);
    try {
      client.destroy();
    } catch (e) {
      ctx.log(`REJECTED connection: pre-auth deadline close failed — ${e}`);
    }
  }, PRE_AUTH_TIMEOUT_MS);
  state.deadline.unref?.();
  client.once("close", () => clearTimeout(state.deadline));
  client.on("data", (chunk) => handleChunk(ctx, client, state, chunk));
}

export function attachConnectionHandler(ctx) {
  assert(typeof ctx === "object", `attachConnectionHandler binds onto ${typeof ctx}, and startHerdrBroker calls it with the context createContext built`);
  ctx.onConnection = (client) => {
    assert(typeof client === "object", `the connection handler serves the socket ${typeof client}, and onConnection binds close, error and data on this very object`);
    onConnection(ctx, client);
  };
}
