import assert from "node:assert/strict";
import { createHostRoute, parseHostTarget } from "./vitoproxy-hostroute.mjs";

export const OMLX_PORT = 8447;
export const OMLX_PATH = "/v1/chat/completions";
export const OMLX_MAX_BYTES = 16 * 1024 * 1024;

export const parseOmlxTarget = parseHostTarget;

export const createOmlxRoute = (options) => {
  assert(typeof options === "object", `createOmlxRoute builds the oMLX route from ${typeof options}, and startServer hands it the target, grant, logDir and logFile it needs`);
  const grant = options.grant;
  assert(grant && typeof grant.name === "string" && typeof grant.value === "string", `createOmlxRoute requires the named oMLX grant, and a route without it would forward an unauthenticated request`);
  assert(grant.name === "OMLX_API_KEY", `createOmlxRoute requires the exact OMLX_API_KEY grant, and another secret would authenticate the Executor route with the wrong credential`);
  const bound = options.maxBytes ?? OMLX_MAX_BYTES;
  assert(bound <= OMLX_MAX_BYTES, `createOmlxRoute got a body bound of ${bound} bytes, and an oMLX route holding more than ${OMLX_MAX_BYTES} would keep what the route's bound exists to refuse`);
  const value = grant.scheme ? `${grant.scheme} ${grant.value}` : grant.value;
  return createHostRoute({ ...options, name: "omlx", path: OMLX_PATH, onlyReason: "omlx-route-chat-completions-only", maxBytes: bound, injection: { header: grant.header, value }, secret: grant.name });
};
