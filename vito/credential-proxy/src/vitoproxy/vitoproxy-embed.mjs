import assert from "node:assert/strict";
import { createHostRoute, parseHostTarget } from "./vitoproxy-hostroute.mjs";

export const EMBED_PORT = 8445;
export const EMBED_PATH = "/v1/embeddings";
export const EMBED_MAX_BYTES = 16 * 1024 * 1024;

export const parseEmbedTarget = parseHostTarget;

export const createEmbedRoute = (options) => {
  assert(typeof options === "object", `createEmbedRoute builds the embed route from ${typeof options}, and startServer hands it the target, logDir and logFile it needs`);
  assert(options.maxBytes === undefined || options.maxBytes <= EMBED_MAX_BYTES, `createEmbedRoute got a body bound of ${options.maxBytes} bytes, and an embed route holding more than ${EMBED_MAX_BYTES} would keep what the route's bound exists to refuse`);
  return createHostRoute({ name: "embed", path: EMBED_PATH, onlyReason: "embed-route-embeddings-only", maxBytes: EMBED_MAX_BYTES, ...options });
};