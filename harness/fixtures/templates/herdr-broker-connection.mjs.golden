export const PRE_AUTH_TIMEOUT_MS = 5000;

function overflow(ctx, client) {
  ctx.log(`REJECTED connection: inbound buffer cap (${ctx.maxBufferBytes} bytes) — closing`);
  ctx.rejectAndClose(client, "cap", "inbound_overflow", `inbound buffer exceeds ${ctx.maxBufferBytes} bytes`);
}

function dispatch(ctx, client, state, line) {
  if (!state.authed) {
    if (!ctx.handleHello(line, client)) return false;
    state.authed = true;
    clearTimeout(state.deadline);
    return true;
  }
  state.frames += 1;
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
  if (state.refused) return;
  if (state.buf.length + chunk.length > ctx.maxBufferBytes) {
    state.refused = true;
    overflow(ctx, client);
    return;
  }
  state.buf = Buffer.concat([state.buf, chunk]);
  let consumed = 0;
  for (;;) {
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
}

function onConnection(ctx, client) {
  if (ctx.connections.size >= ctx.maxConnections) {
    ctx.log(`REJECTED connection: concurrent-connection cap (${ctx.maxConnections})`);
    ctx.rejectAndClose(client, "cap", "cap_exceeded", `concurrent-connection cap (${ctx.maxConnections})`);
    return;
  }
  ctx.connections.add(client);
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
  ctx.onConnection = (client) => onConnection(ctx, client);
}
