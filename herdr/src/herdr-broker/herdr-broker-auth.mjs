import { HELLO_METHOD, constantTimeEqual, errorFrameLine } from "./herdr-broker-wire.mjs";

export function attachAuth(ctx) {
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
      ctx.rejectWith(client, req?.id, "unauthorized");
      client.end();
      return false;
    }
    ctx.log(`connection authenticated id=${req.id}`);
    client.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
    return true;
  };
}
