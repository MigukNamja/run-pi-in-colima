import { createHostRoute, parseHostTarget } from "./vitoproxy-hostroute.mjs";

export const SYSTEMONE_PORT = 8446;
export const SYSTEMONE_PATH = "/v1/systemone";
export const SYSTEMONE_MAX_BYTES = 16 * 1024 * 1024;

export const parseSystemOneTarget = parseHostTarget;

export const createSystemOneRoute = (options) => createHostRoute({
  name: "systemone", path: SYSTEMONE_PATH, onlyReason: "systemone-route-infer-only", maxBytes: SYSTEMONE_MAX_BYTES, ...options,
});