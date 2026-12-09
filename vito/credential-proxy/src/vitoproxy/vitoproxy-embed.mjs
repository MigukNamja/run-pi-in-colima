import { createHostRoute, parseHostTarget } from "./vitoproxy-hostroute.mjs";

export const EMBED_PORT = 8445;
export const EMBED_PATH = "/v1/embeddings";
export const EMBED_MAX_BYTES = 16 * 1024 * 1024;

export const parseEmbedTarget = parseHostTarget;

export const createEmbedRoute = (options) => createHostRoute({
  name: "embed", path: EMBED_PATH, onlyReason: "embed-route-embeddings-only", maxBytes: EMBED_MAX_BYTES, ...options,
});