import { timingSafeEqual } from "node:crypto";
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

const MUTATING = new Set(["POST", "PATCH", "DELETE", "PUT"]);

export function rejectForeignOrigin(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return;
  if (!ALLOWED_ORIGINS.some((pattern) => pattern.test(String(origin)))) {
    throw new StewardHttpError(403, `origin '${origin}' is not allowed for mutations`);
  }
}

export function rejectCrossOriginMutation(req) {
  if (MUTATING.has(req.method ?? "GET")) rejectForeignOrigin(req);
}

export const TOKEN_HEADER = "x-vito-token";

export const MANAGER_TOKEN_HEADER = "x-vito-manager-token";

function tokenMatches(given, want) {
  const a = Buffer.from(String(given ?? ""));
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function rejectMissingToken(req, token, { managerToken = null, managerScoped = false } = {}) {
  if (!MUTATING.has(req.method ?? "GET")) return;
  if (tokenMatches(req.headers[TOKEN_HEADER], token)) return;
  if (managerScoped && managerToken && tokenMatches(req.headers[MANAGER_TOKEN_HEADER], managerToken)) return;
  throw new StewardHttpError(403, `mutations must carry a valid ${TOKEN_HEADER} header`);
}
