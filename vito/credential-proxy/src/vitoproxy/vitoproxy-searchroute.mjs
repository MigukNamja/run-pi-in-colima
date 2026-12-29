import assert from "node:assert/strict";
import http from "node:http";
import { egressRecord, logRecord } from "./vitoproxy-egresslog.mjs";
import { denyRequest, parseHostTarget } from "./vitoproxy-hostroute.mjs";
import { relay, stripClientHeaders, RELAY_IDLE_MS } from "./vitoproxy-forward.mjs";

export const SEARCH_PORT = 8448;
export const SEARCH_PATH = "/search";
export const SEARCH_MAX_URL_BYTES = 8 * 1024;

const STRIPPED = ["authorization", "cookie", "forwarded", "x-api-key"];

export const parseSearchTarget = parseHostTarget;

function assertSearchTarget(target) {
  assert(typeof target === "object" && target !== null, `createSearchRoute relays to ${typeof target}, and the route's target comes from a parsed host:port`);
  const { host, port } = target;
  assert(typeof host === "string" && host.length > 0, `createSearchRoute relays to host ${JSON.stringify(host)}, and a target without a host would send the route's relay nowhere`);
  assert(Number.isInteger(port) && port >= 1 && port <= 65535, `createSearchRoute relays to port ${port}, and a port outside 1-65535 is one the upstream cannot bind`);
  return { host, port };
}

export function searchRefusal(req) {
  assert(typeof req === "object" && req !== null, `searchRefusal reads ${typeof req}, and the route hands it the request whose method, path and headers decide the refusal`);
  const { method, url, headers } = req;
  assert(typeof headers === "object" && headers !== null, `searchRefusal reads the ${typeof headers} headers off the request, and a request without a headers object would make every body-bound check read undefined`);
  if (method !== "GET") return "search-route-get-only";
  if (typeof url !== "string" || url.split("?", 1)[0] !== SEARCH_PATH) return "search-route-search-only";
  if (Buffer.byteLength(url) > SEARCH_MAX_URL_BYTES) return "search-route-url-bound";
  if (headers["content-length"] !== undefined || headers["transfer-encoding"] !== undefined) return "search-route-body-bound";
  return null;
}

export function createSearchRoute({ target, logDir, logFile, idleMs = RELAY_IDLE_MS, upstream = (host, port) => ({ host, port, secure: false }) } = {}) {
  assert(typeof upstream === "function", `createSearchRoute reaches the upstream through ${typeof upstream}, and every caller hands it the target's upstream builder`);
  assert(Number.isInteger(idleMs) && idleMs >= 0, `createSearchRoute cuts idle relays at ${idleMs}ms, and a bound that is not a whole number or is negative would misstate the timeout the relay dies at`);
  const { host, port } = assertSearchTarget(target);
  const record = egressRecord({ logDir, file: logFile });
  return http.createServer((req, res) => {
    const log = (status, bytes) => {
      assert(Number.isInteger(status), `log files status ${status}, and every entry this route logs carries a 403 or the relay's own status`);
      assert(Number.isInteger(bytes), `log files ${bytes} bytes, and a count that is not whole would misstate what crossed the route`);
      return record(logRecord({ host, port, method: req.method, status, bytes, secret: null }));
    };
    const deny = denyRequest(req, res, host, log);
    const reason = searchRefusal(req);
    if (reason !== null) return deny(reason);
    req.headers = stripClientHeaders(req.headers, STRIPPED);
    relay(req, res, { host, port, secure: false, path: req.url, upstream }, { done: log, idleMs });
  });
}