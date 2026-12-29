import assert from "node:assert/strict";
import { createHostRoute, parseHostTarget } from "./vitoproxy-hostroute.mjs";

export const SPLASH_PORT = 8447;
export const SPLASH_PATH = "/v1/chat/completions";
export const SPLASH_MAX_BYTES = 16 * 1024 * 1024;

export const parseSplashTarget = parseHostTarget;

export const createSplashRoute = (options) => {
  assert(typeof options === "object", `createSplashRoute builds the splash route from ${typeof options}, and startServer hands it the target, grant, logDir and logFile it needs`);
  const grant = options.grant;
  assert(grant && typeof grant.name === "string" && typeof grant.value === "string", `createSplashRoute requires the named splash grant, and a route without it would forward an unauthenticated request`);
  assert(grant.name === "SPLASH_API_KEY", `createSplashRoute requires the exact SPLASH_API_KEY grant, and another secret would authenticate the Executor route with the wrong credential`);
  const bound = options.maxBytes ?? SPLASH_MAX_BYTES;
  assert(bound <= SPLASH_MAX_BYTES, `createSplashRoute got a body bound of ${bound} bytes, and a splash route holding more than ${SPLASH_MAX_BYTES} would keep what the route's bound exists to refuse`);
  const value = grant.scheme ? `${grant.scheme} ${grant.value}` : grant.value;
  return createHostRoute({ ...options, name: "splash", path: SPLASH_PATH, onlyReason: "splash-route-chat-completions-only", maxBytes: bound, injection: { header: grant.header, value }, secret: grant.name });
};