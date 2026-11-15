import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function readTaskBody(req) {
  return new Promise((resolvePromise) => {
    const chunks = [];
    let settled = false;
    req.on("data", (chunk) => {
      if (!settled) chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw === "") return resolvePromise(null);
      try {
        resolvePromise(JSON.parse(raw));
    } catch {
        resolvePromise(undefined);
      }
    });
    req.on("error", () => {
      if (settled) return;
      settled = true;
      resolvePromise(undefined);
    });
  });
}

export function replyJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export function serveFixtureBytes(res, row) {
  let body;
  try {
    body = readFileSync(row.abs);
  } catch (e) {
    replyJson(res, 500, { error: `cockpit: index names ${row.file} but it is unreadable: ${e?.message ?? e}` });
    return;
  }
  res.writeHead(row.status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(body);
}

export function serveIdleSse(res, streams) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  res.write(": steward event stream — no events are produced\n\n");
  const keepAlive = setInterval(() => {
    try {
      res.write(": keep-alive\n\n");
    } catch {}
  }, 25_000);
  const cleanup = () => {
    clearInterval(keepAlive);
    streams.delete(cleanup);
    try {
      res.end();
    } catch {}
  };
  streams.add(cleanup);
  res.on("close", cleanup);
}

export function logUnmatched(ctx, line) {
  if (!ctx.unmatchedLog) return;
  try {
    mkdirSync(dirname(ctx.unmatchedLog), { recursive: true });
    appendFileSync(ctx.unmatchedLog, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}
