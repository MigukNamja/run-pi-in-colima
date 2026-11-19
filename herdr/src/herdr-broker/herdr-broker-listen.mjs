import net from "node:net";
import { armWatchdog, stopWatchdog } from "./herdr-broker-watchdog.mjs";
import { stopSessionLeg } from "./herdr-broker-session-meta.mjs";
import { assertWired } from "./herdr-broker-context.mjs";

function onListening(ctx, resolve) {
  const server = ctx.server;
  ctx.listening = true;
  const addr = server.address();
  if (addr && typeof addr === "object") ctx.boundPort = addr.port;
  if (ctx.resolved) {
    ctx.log(`broker listener REBOUND on 127.0.0.1:${ctx.boundPort} — the fork's baked addr:port is restored (spec §5.4)`);
    return;
  }
  ctx.resolved = true;
  ctx.log(`listening on 127.0.0.1:${ctx.boundPort} (pane ${ctx.paneId}, upstream ${ctx.socketPath})`);
  armWatchdog(ctx);
  resolve({
    port: ctx.boundPort,
    addr: `${ctx.dialHost}:${ctx.boundPort}`,
    token: ctx.token,
    pause: ctx.pause,
    resume: ctx.resume,
    isListening: () => ctx.listening,
    rebind: ctx.rebind,
    stop: ctx.stop,
  });
}

function onError(ctx, resolve, e) {
  if (!ctx.resolved) {
    ctx.log(
      `FAIL CLOSED: bind 127.0.0.1 failed: ${e.code || e.message} — broker not started; scrape tier runs from t0 (spec §3.2)`,
    );
    resolve(undefined);
    return;
  }
  ctx.listening = false;
  ctx.log(`broker listener ERROR (${e.code || e.message}) — marked down; the ladder rebinds the same addr:port (spec §5.4)`);
  try {
    ctx.server.close();
  } catch {
  }
}

function rebind(ctx) {
  if (ctx.watchdogDone) return Promise.resolve(false);
  if (ctx.listening) return Promise.resolve(true);
  return new Promise((res) => {
    const ok = () => {
      cleanup();
      res(true);
    };
    const fail = () => {
      cleanup();
      res(false);
    };
    const cleanup = () => {
      ctx.server.removeListener("listening", ok);
      ctx.server.removeListener("error", fail);
    };
    ctx.server.once("listening", ok);
    ctx.server.once("error", fail);
    try {
      ctx.server.listen(ctx.boundPort, "127.0.0.1");
    } catch {
      cleanup();
      res(false);
    }
  });
}

export function stopBroker(ctx) {
  stopSessionLeg(ctx);
  stopWatchdog(ctx);
  ctx.listening = false;
  try {
    ctx.server.close();
  } catch {
  }
  for (const client of ctx.connections) {
    try {
      client.destroy();
    } catch {
    }
  }
}

export function startListener(ctx, resolve) {
  ctx.stop = () => stopBroker(ctx);
  ctx.rebind = () => rebind(ctx);
  assertWired(ctx);
  ctx.server = net.createServer((client) => ctx.onConnection(client));
  ctx.server.unref();
  ctx.server.on("listening", () => onListening(ctx, resolve));
  ctx.server.on("error", (e) => onError(ctx, resolve, e));
  ctx.server.listen(0, "127.0.0.1");
}
