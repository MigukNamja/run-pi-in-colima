import assert from "node:assert/strict";
import { createHostRoute, parseHostTarget } from "./vitoproxy-hostroute.mjs";

export const SYSTEMONE_PORT = 8446;
export const SYSTEMONE_PATH = "/v1/systemone";
export const SYSTEMONE_MAX_BYTES = 16 * 1024 * 1024;

export const parseSystemOneTarget = parseHostTarget;

export const createSystemOneRoute = (options) => {
  assert(typeof options === "object", `createSystemOneRoute builds the systemone route from ${typeof options}, and startServer hands it the target, logDir and logFile it needs`);
  const bound = options.maxBytes ?? SYSTEMONE_MAX_BYTES;
  assert(bound <= SYSTEMONE_MAX_BYTES, `createSystemOneRoute got a body bound of ${bound} bytes, and a systemone route holding more than ${SYSTEMONE_MAX_BYTES} would keep what the route's bound exists to refuse`);
  return createHostRoute({ name: "systemone", path: SYSTEMONE_PATH, onlyReason: "systemone-route-infer-only", maxBytes: bound, ...options });
};