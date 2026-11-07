import net from "node:net";
import { errorFrameLine, frameAccepted } from "./herdr-broker-wire.mjs";

export function attachUpstream(ctx) {
  ctx.forwardUpstream = (frame) => {
    return new Promise((resolveFrame) => {
      ctx.log(`-> ${frame.method} state=${frame.params?.state ?? "-"} seq=${frame.params?.seq ?? "-"} pane=${ctx.paneId}`);
      let done = false;
      const finish = (line) => {
        if (done) return;
        done = true;
        clearTimeout(guard);
        try {
          up.destroy();
        } catch {
        }
        resolveFrame(line);
      };
      const guard = setTimeout(
        () => finish(errorFrameLine(frame?.id, "upstream_timeout", `no reply within ${ctx.upstreamTimeoutMs}ms`)),
        ctx.upstreamTimeoutMs,
      );
      guard.unref?.();
      const up = net.createConnection(ctx.socketPath);
      up.write(`${JSON.stringify(frame)}\n`);
      up.on("error", (e) => {
        ctx.log(`upstream dial FAILED (${e.code || e.message}) — relaying error frame`);
        ctx.onUpstreamFailure?.(String(e.code || e.message));
        finish(errorFrameLine(frame?.id, "upstream_failed", String(e.code || e.message)));
      });
      let buf = "";
      up.on("data", (d) => {
        buf += d.toString();
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        finish(buf.slice(0, nl + 1));
      });
      up.on("end", () => finish(errorFrameLine(frame?.id, "upstream_failed", "upstream closed without a reply")));
    });
  };

  ctx.forwardAllowed = async (req, params, client) => {
    const resp = await ctx.forwardUpstream({ ...req, params });
    if (!client.destroyed) client.write(resp);
    if (req.method === "pane.release_agent" && ctx.paneHeld && frameAccepted(resp)) {
      ctx.paneHeld = false;
      ctx.log(`pane RELEASED upstream (seq=${params.seq}) — the restore leg's session reporting unlatches until the next accepted state report`);
    }
    if (req.method === "pane.report_agent" && !ctx.paneHeld) {
      if (frameAccepted(resp)) {
        ctx.paneHeld = true;
        void ctx.reportSessionMeta("state-report-forwarded");
      } else {
        ctx.log(`state report NOT accepted upstream (seq=${params.seq}) — resume reporting stays gated`);
      }
    }
  };
}
