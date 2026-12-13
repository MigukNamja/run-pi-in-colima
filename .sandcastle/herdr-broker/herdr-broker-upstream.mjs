import assert from "node:assert/strict";
import net from "node:net";
import { errorFrameLine, frameAccepted } from "./herdr-broker-wire.mjs";

function armUpstreamTimeout(reply, ctx, frame, finish) {
  assert(Number.isInteger(ctx.upstreamTimeoutMs), `armUpstreamTimeout fires at ${ctx.upstreamTimeoutMs}ms, and contextOptions arms the budget from the timeout constant the wire module exports`);
  assert(typeof finish === "function", `armUpstreamTimeout settles through ${typeof finish}, and the reply's finisher is the only path that clears the guard`);
  reply.guard = setTimeout(
    () => finish(errorFrameLine(frame?.id, "upstream_timeout", `no reply within ${ctx.upstreamTimeoutMs}ms`)),
    ctx.upstreamTimeoutMs,
  );
  reply.guard.unref?.();
}

function relayUpstreamFailure(ctx, frame, error, finish) {
  assert(typeof error === "object", `relayUpstreamFailure relays ${typeof error}, and net delivers Error objects on the socket error event`);
  assert(typeof error.code === "string" || error.code === undefined, `relayUpstreamFailure relays the cause ${JSON.stringify(String(error.code || error.message))}, and a dial failure carries the errno string or a bare message`);
  const cause = String(error.code || error.message);
  ctx.log(`upstream dial FAILED (${cause}) — relaying error frame`);
  ctx.onUpstreamFailure?.(cause);
  finish(errorFrameLine(frame?.id, "upstream_failed", cause));
}

function upstreamFinisher(reply, resolveFrame) {
  assert(typeof resolveFrame === "function", `upstreamFinisher settles through ${typeof resolveFrame}, and upstreamReply's promise resolves with the very line this returns`);
  return (line) => {
    assert(typeof line === "string", `upstreamFinisher settles with ${typeof line}, and every caller hands it the reply line or an error frame line`);
    if (reply.done) return;
    reply.done = true;
    if (reply.guard) clearTimeout(reply.guard);
    try {
      reply.socket.destroy();
    } catch {
    }
    resolveFrame(line);
  };
}

function upstreamReply(ctx, frame) {
  assert(typeof ctx.socketPath === "string", `upstreamReply dials ${typeof ctx.socketPath}, and every ctx carries the broker socket path the ladder's probe dials too`);
  assert(typeof ctx.paneId === "string", `upstreamReply logs the frame for pane ${JSON.stringify(ctx.paneId)}, and startHerdrBroker refuses to start without one`);
  return new Promise((resolveFrame) => {
    ctx.log(`-> ${frame.method} state=${frame.params?.state ?? "-"} seq=${frame.params?.seq ?? "-"} pane=${ctx.paneId}`);
    const reply = { done: false, guard: null, socket: null };
    const finish = upstreamFinisher(reply, resolveFrame);
    armUpstreamTimeout(reply, ctx, frame, finish);
    reply.socket = net.createConnection(ctx.socketPath);
    reply.socket.write(`${JSON.stringify(frame)}\n`);
    let buf = "";
    reply.socket.on("error", (error) => relayUpstreamFailure(ctx, frame, error, finish));
    reply.socket.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      finish(buf.slice(0, nl + 1));
    });
    reply.socket.on("end", () => finish(errorFrameLine(frame?.id, "upstream_failed", "upstream closed without a reply")));
  });
}

function unlatchReleasedPane(ctx, req, params, resp) {
  assert(typeof req.method === "string", `unlatchReleasedPane matches ${JSON.stringify(req.method)}, and forwardAllowed only routes frames the allow-list admitted`);
  assert(typeof params === "object", `unlatchReleasedPane reads the stamp from ${typeof params}, and sanitizeReport built these params before the frame left the broker`);
  if (req.method === "pane.release_agent" && ctx.paneHeld && frameAccepted(resp)) {
    ctx.paneHeld = false;
    ctx.log(`pane RELEASED upstream (seq=${params.seq}) — the restore leg's session reporting unlatches until the next accepted state report`);
  }
}

function latchStateReport(ctx, req, params, resp) {
  assert(typeof ctx.paneHeld === "boolean", `latchStateReport branches on paneHeld=${ctx.paneHeld}, and brokerState opens the latch false until an accepted report raises it`);
  assert(typeof ctx.reportSessionMeta === "function", `latchStateReport re-reports through ${typeof ctx.reportSessionMeta}, and startResumeLeg wires it before the listener starts`);
  if (req.method !== "pane.report_agent" || ctx.paneHeld) return;
  if (frameAccepted(resp)) {
    ctx.paneHeld = true;
    void ctx.reportSessionMeta("state-report-forwarded");
  } else {
    ctx.log(`state report NOT accepted upstream (seq=${params.seq}) — resume reporting stays gated`);
  }
}

async function forwardAllowed(ctx, req, params, client) {
  assert(typeof client.write === "function", `forwardAllowed answers the client through ${typeof client.write}, and dispatch hands it the connection the frame arrived on`);
  const resp = await ctx.forwardUpstream({ ...req, params });
  assert(typeof resp === "string", `forwardAllowed relays ${typeof resp}, and upstreamReply resolves with the reply line the upstream socket wrote`);
  if (!client.destroyed) client.write(resp);
  unlatchReleasedPane(ctx, req, params, resp);
  latchStateReport(ctx, req, params, resp);
}

export function attachUpstream(ctx) {
  assert(typeof ctx === "object", `attachUpstream binds onto ${typeof ctx}, and startHerdrBroker calls it with the context createContext built`);
  ctx.forwardUpstream = (frame) => {
    assert(typeof frame === "object", `the upstream dials ${typeof frame}, and every caller hands it a JSON frame built before the socket opened`);
    return upstreamReply(ctx, frame);
  };
  ctx.forwardAllowed = (req, params, client) => forwardAllowed(ctx, req, params, client);
}
