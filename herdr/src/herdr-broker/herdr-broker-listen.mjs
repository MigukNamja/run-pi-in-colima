import assert from "node:assert/strict";
import net from "node:net";
import { armWatchdog, stopWatchdog } from "./herdr-broker-watchdog.mjs";
import { stopSessionLeg } from "./herdr-broker-session-meta.mjs";
import { assertWired } from "./herdr-broker-context.mjs";

function onListening(ctx, resolve) {
  assert(typeof ctx.dialHost === "string", `onListening hands the dialer the host ${typeof ctx.dialHost}, and every ctx carries the string dialHost the ladder dials`);
  const server = ctx.server;
  ctx.listening = true;
  const addr = server.address();
  if (addr && typeof addr === "object") ctx.boundPort = addr.port;
  assert(ctx.boundPort > 0, `onListening reports port ${ctx.boundPort} to the resolver, and a zero port means the listening address carried no TCP port`);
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
  assert(e instanceof Error, `onError explains the bind failure ${JSON.stringify(e.message)}, and net delivers Error objects on the error event`);
  assert(typeof ctx.resolved === "boolean", `onError branches on resolved=${ctx.resolved}, and the start promise resolves exactly once — either the bind failed or the listener came up`);
  if (!ctx.resolved) {
    ctx.log(
      `FAIL CLOSED: bind 127.0.0.1 failed: ${e.code || e.message} — broker not started; scrape tier runs from t0 (spec §3.2)`,
    );
    resolve(undefined);
    return;
  }
  ctx.listening = false;
  ctx.log(`broker listener ERROR (${e.code || e.message}) — marked down; the ladder rebinds the same addr:port (spec §5.4)`);
  ctx.server.close((closeError) => {
    if (closeError) ctx.log(`broker listener close FAILED (${closeError.code || closeError.message}) — the down tier stays marked down`);
  });
}

function rebind(ctx) {
  if (ctx.watchdogDone) return Promise.resolve(false);
  if (ctx.listening) return Promise.resolve(true);
  assert(ctx.server instanceof net.Server, `rebind redials through the net server ${typeof ctx.server}, and startListener builds it with net.createServer before the first listen`);
  assert(Number.isInteger(ctx.boundPort), `rebind redials port ${ctx.boundPort}, and it only ever redials the port the first bind recorded`);
  return new Promise((res) => {
    function detach() {
      assert(typeof ctx.server.removeListener === "function", `detach removes the one-shot pair through ${typeof ctx.server.removeListener}, and both handlers are removed before the promise settles`);
      ctx.server.removeListener("listening", ok);
      ctx.server.removeListener("error", fail);
      assert(ctx.server.listenerCount("listening") >= 1, `detach removed the rebind pair and ${ctx.server.listenerCount("listening")} listening listeners remain, and startListener's permanent handler must survive or the broker goes silent after a rebind`);
    }
    function ok() {
      assert(ctx.server.listening === true, `ok resolves the rebind while net reports listening=${ctx.server.listening}, and the promise may claim success only on a socket that is actually bound`);
      assert(ctx.listening === true, `ok marks the tier up as ctx.listening=${ctx.listening}, and the ladder's isListening reads this flag between ticks`);
      detach();
      res(true);
    }
    function fail(e) {
      assert(typeof res === "function", `fail answers the listen error through ${typeof res}, and rebind resolves false so the ladder keeps the fallback tier`);
      assert(typeof e.code === "string" || e.code === undefined, `fail answers the bind failure code ${JSON.stringify(e.code)}, and a listen error carries the errno string net sets`);
      detach();
      res(false);
    }
    ctx.server.once("listening", ok);
    ctx.server.once("error", fail);
    try {
      ctx.server.listen(ctx.boundPort, "127.0.0.1");
    } catch {
      detach();
      res(false);
    }
  });
}

export function stopBroker(ctx) {
  assert(typeof ctx.server.close === "function", `stopBroker takes the listener down through ${typeof ctx.server.close}, and startListener builds the server before the first listen`);
  stopSessionLeg(ctx);
  stopWatchdog(ctx);
  ctx.listening = false;
  const closed = new Promise((res) => {
    ctx.server.close((closeError) => {
      if (closeError) ctx.log(`stopBroker close FAILED (${closeError.code || closeError.message}) — the stopped broker's socket may outlive the stop`);
      res();
    });
  });
  for (const client of ctx.connections) {
    assert(typeof client.destroy === "function", `stopBroker destroys the live socket through ${typeof client.destroy}, and every connection the broker accepted is a socket`);
    client.destroy();
  }
  return closed;
}

export function startListener(ctx, resolve) {
  assert(typeof ctx.token === "string", `startListener hands the dialer the token of ${typeof ctx.token}, and createContext arms it from generateToken before anything listens`);
  assert(typeof ctx.paneId === "string", `startListener names the pane ${JSON.stringify(ctx.paneId)} in its log line, and startHerdrBroker refuses to start without one`);
  ctx.stop = () => stopBroker(ctx);
  ctx.rebind = () => rebind(ctx);
  assertWired(ctx);
  ctx.server = net.createServer((client) => ctx.onConnection(client));
  ctx.server.unref();
  ctx.server.on("listening", () => onListening(ctx, resolve));
  ctx.server.on("error", (e) => onError(ctx, resolve, e));
  ctx.server.listen(0, "127.0.0.1");
}
