import assert from "node:assert/strict";
import { HELLO_METHOD, constantTimeEqual, errorFrameLine } from "./herdr-broker-wire.mjs";

export function attachAuth(ctx) {
  assert(typeof ctx.log === "function", `attachAuth wires auth onto ${typeof ctx.log}, and every ctx comes from createContext, which defaults log to a no-op function`);
  ctx.rejectWith = (client, reqId, code, message) => {
    client.write(errorFrameLine(reqId, code, message));
  };

  ctx.rejectAndClose = (client, reqId, code, message) => {
    ctx.rejectWith(client, reqId, code, message);
    const t = setTimeout(() => {
      try {
        client.destroy();
      } catch {
      }
    }, 250);
    t.unref?.();
    client.once("close", () => clearTimeout(t));
  };

  ctx.handleHello = (line, client) => {
    assert(typeof ctx.token === "string", `handleHello admits clients by comparing their hello token against ${typeof ctx.token}, and createContext arms it from generateToken before the listener starts`);
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      ctx.log(`REJECTED unparseable hello — closing`);
      ctx.rejectAndClose(client, undefined, "invalid", "hello is not a JSON line");
      return false;
    }
    if (req?.method !== HELLO_METHOD || !constantTimeEqual(req?.params?.token, ctx.token)) {
      ctx.log(`REJECTED connection (bad token) id=${req?.id ?? "?"}`);
      ctx.rejectAndClose(client, req?.id, "unauthorized");
      return false;
    }
    ctx.log(`connection authenticated id=${req.id}`);
    client.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
    return true;
  };
}
