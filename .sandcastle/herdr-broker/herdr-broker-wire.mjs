import crypto from "node:crypto";

export const HELLO_METHOD = "broker.hello";
export const ALLOWED_METHODS = new Set(["pane.report_agent", "pane.release_agent"]);
export const ALLOWED_STATES = new Set(["idle", "working", "blocked", "unknown"]);
export const STRIPPED_KEYS = ["agent_session_id", "agent_session_path", "resume_argv"];
export const DEFAULT_MAX_CONNECTIONS = 16;
export const DEFAULT_MAX_FRAMES_PER_CONNECTION = 128;
export const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;
export const UPSTREAM_TIMEOUT_MS = 5000;
export const CONTAINER_REMOVAL_POLL_MS = 10000;
export const CONTAINER_INSPECT_TIMEOUT_MS = 5000;


export const CONTAINER_SESSION_DIR = "/home/agent/workspace/.sandcastle/pi-sessions";
export const RESUME_HINT = "re-run bin/tui.sh to restore the interactive session";

export function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function constantTimeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

export function errorFrameLine(id, code, message) {
  return `${JSON.stringify({ id: id ?? "?", error: { code, ...(message ? { message } : {}) } })}\n`;
}

export function frameAccepted(resp) {
  try {
    const frame = JSON.parse(resp);
    return typeof frame === "object" && frame !== null && "result" in frame && !("error" in frame);
  } catch {
    return false;
  }
}
