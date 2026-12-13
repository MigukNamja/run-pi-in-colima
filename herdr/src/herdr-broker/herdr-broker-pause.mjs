import assert from "node:assert/strict";

export function attachPauseGate(ctx) {
  assert(typeof ctx.nextSeq === "function", `the pause gate re-stamps the held frame through ${typeof ctx.nextSeq}, and wireCounters wires the counter before the listener starts`);
  assert(ctx.held === null || typeof ctx.held === "object", `the pause gate holds at most one frame, and resume forwards exactly the held one — anything else is a wiring fault`);
  ctx.refuseHeld = (h, code, message) => {
    ctx.log(`REJECTED ${h.req?.method ?? "(no method)"} (${code}) id=${h.req?.id ?? "?"}`);
    if (!h.client || h.client.destroyed) return;
    ctx.rejectWith(h.client, h.req?.id, code, message);
  };

  ctx.pause = () => {
    const h = ctx.held;
    ctx.held = null;
    if (h) ctx.refuseHeld(h, "paused", "broker paused (ladder engage): held report not forwarded");
    if (ctx.paused) return;
    ctx.paused = true;
    ctx.pauseGen++;
    ctx.paneHeld = false;
    ctx.reportedSession = null;
    ctx.log("broker tier PAUSED (ladder engage, spec §5.2/§5.3) — container frames held, restore leg gated off");
  };

  ctx.resume = () => {
    if (!ctx.paused) return;
    ctx.paused = false;
    ctx.log("broker tier RESUMED (ladder recovery, spec §5.3/§5.4) — held frame forwards now; restore leg re-gates on the next accepted state report");
    const h = ctx.held;
    ctx.held = null;
    if (h) {
      h.params.seq = ctx.nextSeq();
      void ctx.forwardAllowed(h.req, h.params, h.client);
    }
  };
}
