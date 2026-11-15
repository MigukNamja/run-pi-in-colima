import { StewardHttpError } from "./supervisor.mjs";

export function replyJson(res, status, body) {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export function failRequest(res, e) {
  const status = e instanceof StewardHttpError ? e.status : validStatus(e?.status);
  if (res.headersSent) {
    try {
      res.end();
    } catch {}
    return;
  }
  replyJson(res, status, { error: e?.message ?? String(e) });
}

function validStatus(candidate) {
  return Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 500;
}

export function notFound(res, message) {
  throw new StewardHttpError(404, message);
}

const ALLOWED_HOSTS = [/^127\.0\.0\.1(?::\d+)?$/, /^localhost(?::\d+)?$/];

export function rejectForeignHost(req) {
  const host = String(req.headers.host ?? "");
  if (!ALLOWED_HOSTS.some((pattern) => pattern.test(host))) {
    throw new StewardHttpError(403, `host '${host || "(none)"}' is not the steward's loopback origin`);
  }
}

const ALLOWED_ORIGINS = [/^https?:\/\/127\.0\.0\.1(?::\d+)?$/, /^https?:\/\/localhost(?::\d+)?$/];

export function rejectCrossOriginMutation(req) {
  if (req.method !== "POST") return;
  const origin = req.headers.origin;
  if (origin === undefined) return;
  if (!ALLOWED_ORIGINS.some((pattern) => pattern.test(String(origin)))) {
    throw new StewardHttpError(403, `origin '${origin}' is not allowed for mutations`);
  }
}
