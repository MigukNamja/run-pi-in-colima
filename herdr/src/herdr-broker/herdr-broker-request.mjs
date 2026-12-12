import assert from "node:assert/strict";
import { ALLOWED_METHODS } from "./herdr-broker-wire.mjs";
import { sanitizeReport } from "./herdr-broker-report.mjs";

function hold(ctx, req, params, client) {
  assert(typeof req.method === "string", `hold logs the held frame by ${JSON.stringify(req.method)}, and handleRequest only routes methods the allow-list admits`);
  assert(ctx.paused === true, `hold runs while the broker is paused, and handleRequest routes held frames exclusively through the pause gate`);
  const displaced = ctx.held;
  ctx.held = { req, params, client };
  ctx.log(`HELD ${req.method} state=${params.state ?? "-"} (broker paused — the fallback tier owns the row, spec §5.3)`);
  if (displaced) ctx.refuseHeld(displaced, "superseded", "held report displaced by a newer report (latest-wins)");
}

async function handleRequest(ctx, line, client, frames) {
  assert(typeof line === "string", `handleRequest parses ${typeof line}, and dispatch splits the socket buffer into lines before it dispatches`);
  assert(Number.isInteger(frames), `handleRequest labels the frame it counts as ${JSON.stringify(frames)}, and dispatch increments the per-connection counter before every frame`);
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    ctx.log(`REJECTED unparseable frame ${frames} — closing`);
    ctx.rejectAndClose(client, undefined, "invalid", "frame is not a JSON line");
    return;
  }
  const method = req?.method;
  if (!ALLOWED_METHODS.has(method)) {
    ctx.log(`REJECTED ${method ?? "(no method)"} (disallowed) id=${req?.id ?? "?"}`);
    ctx.rejectWith(client, req?.id, "method_not_allowed");
    return;
  }
  const result = sanitizeReport(req?.params, {
    paneId: ctx.paneId,
    source: ctx.source,
    agent: ctx.agent,
    nextSeq: ctx.nextSeq,
    requireState: method === "pane.report_agent",
  });
  if (!result.ok) {
    ctx.log(`REJECTED ${method} (invalid: ${result.reason}) id=${req?.id ?? "?"}`);
    ctx.rejectWith(client, req?.id, "invalid", result.reason);
    return;
  }
  if (ctx.paused) {
    hold(ctx, req, result.params, client);
    return;
  }
  await ctx.forwardAllowed(req, result.params, client);
}

export function attachRequestGate(ctx) {
  assert(typeof ctx === "object", `attachRequestGate binds onto ${typeof ctx}, and startHerdrBroker calls it with the context createContext built`);
  ctx.handleRequest = (line, client, frames) => {
    assert(typeof client === "object", `the request gate serves the socket ${typeof client}, and dispatch hands it the connection the frame arrived on`);
    return handleRequest(ctx, line, client, frames);
  };
}
