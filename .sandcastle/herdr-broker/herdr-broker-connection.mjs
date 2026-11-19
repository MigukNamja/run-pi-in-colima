function overflow(ctx, client) {
  ctx.log(`REJECTED connection: inbound buffer cap (${ctx.maxBufferBytes} bytes) — closing`);
  ctx.rejectAndClose(client, "cap", "inbound_overflow", `inbound buffer exceeds ${ctx.maxBufferBytes} bytes`);
}

function dispatch(ctx, client, state, line) {
  if (!state.authed) {
    if (!ctx.handleHello(line, client)) return false;
    state.authed = true;
    return true;
  }
  state.frames += 1;
  if (state.frames > ctx.maxFramesPerConnection) {
    ctx.log(`REJECTED frame ${state.frames}: per-connection cap (${ctx.maxFramesPerConnection}) — closing`);
    ctx.rejectWith(client, "cap", "cap_exceeded");
    client.destroy();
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
  state.buf += chunk.toString();
  let nl;
  while ((nl = state.buf.indexOf("\n")) >= 0) {
    const line = state.buf.slice(0, nl);
    state.buf = state.buf.slice(nl + 1);
    if (!line.trim()) continue;
    if (!dispatch(ctx, client, state, line)) return;
  }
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
  const state = { buf: "", frames: 0, authed: false, refused: false };
  client.on("data", (chunk) => handleChunk(ctx, client, state, chunk));
}

export function attachConnectionHandler(ctx) {
  ctx.onConnection = (client) => onConnection(ctx, client);
}
