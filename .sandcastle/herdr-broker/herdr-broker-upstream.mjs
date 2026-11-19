import net from "node:net";
import { errorFrameLine, frameAccepted } from "./herdr-broker-wire.mjs";

function armUpstreamTimeout(reply, ctx, frame, finish) {
  reply.guard = setTimeout(
    () => finish(errorFrameLine(frame?.id, "upstream_timeout", `no reply within ${ctx.upstreamTimeoutMs}ms`)),
    ctx.upstreamTimeoutMs,
  );
  reply.guard.unref?.();
}

function relayUpstreamFailure(ctx, frame, error, finish) {
  const cause = String(error.code || error.message);
  ctx.log(`upstream dial FAILED (${cause}) — relaying error frame`);
  ctx.onUpstreamFailure?.(cause);
  finish(errorFrameLine(frame?.id, "upstream_failed", cause));
}

function upstreamFinisher(reply, resolveFrame) {
  return (line) => {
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
  if (req.method === "pane.release_agent" && ctx.paneHeld && frameAccepted(resp)) {
    ctx.paneHeld = false;
    ctx.log(`pane RELEASED upstream (seq=${params.seq}) — the restore leg's session reporting unlatches until the next accepted state report`);
  }
}

function latchStateReport(ctx, req, params, resp) {
  if (req.method !== "pane.report_agent" || ctx.paneHeld) return;
  if (frameAccepted(resp)) {
    ctx.paneHeld = true;
    void ctx.reportSessionMeta("state-report-forwarded");
  } else {
    ctx.log(`state report NOT accepted upstream (seq=${params.seq}) — resume reporting stays gated`);
  }
}

async function forwardAllowed(ctx, req, params, client) {
  const resp = await ctx.forwardUpstream({ ...req, params });
  if (!client.destroyed) client.write(resp);
  unlatchReleasedPane(ctx, req, params, resp);
  latchStateReport(ctx, req, params, resp);
}

export function attachUpstream(ctx) {
  ctx.forwardUpstream = (frame) => upstreamReply(ctx, frame);
  ctx.forwardAllowed = (req, params, client) => forwardAllowed(ctx, req, params, client);
}
