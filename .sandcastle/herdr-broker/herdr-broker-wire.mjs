import assert from "node:assert/strict";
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
  const token = crypto.randomBytes(32).toString("hex");
  assert(token.length === 64, `generateToken issued ${token.length} characters of token, and the 32 random bytes it draws always encode to 64 hex characters`);
  assert(/^[0-9a-f]{64}$/.test(token), `generateToken issued a token outside the hex range, and constantTimeEqual only ever compares it against a client hello of the same shape`);
  return token;
}

export function constantTimeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  assert(typeof b === "string", `constantTimeEqual compares the server token as ${typeof b}, and the broker only arms it with the hex string generateToken issued`);
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  const equal = crypto.timingSafeEqual(ab, bb);
  assert(typeof equal === "boolean", `constantTimeEqual answered ${typeof equal} for equal-length tokens, and handleHello admits a client only on a strict true`);
  return equal;
}

export function errorFrameLine(id, code, message) {
  assert(typeof code === "string", `errorFrameLine frames code ${JSON.stringify(code)}, and every caller passes a literal error code like invalid or upstream_timeout`);
  const label = id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id)) ? id : undefined;
  const line = `${JSON.stringify({ id: label ?? "?", error: { code, ...(message ? { message } : {}) } })}\n`;
  const frame = JSON.parse(line);
  assert(typeof frame.id === "string" || typeof frame.id === "number", `errorFrameLine built id ${JSON.stringify(frame.id)}, and clients correlate the reply by the id they sent, which the frame must carry as a string or number`);
  return line;
}

export function frameAccepted(resp) {
  assert(typeof resp === "string", `frameAccepted judges ${typeof resp}, and callers hand it the raw reply line the upstream socket wrote`);
  try {
    const frame = JSON.parse(resp);
    const accepted = typeof frame === "object" && frame !== null && "result" in frame && !("error" in frame);
    assert(typeof accepted === "boolean", `frameAccepted judged ${JSON.stringify(frame)} as ${typeof accepted}, and the caller latches the pane only on a strict true`);
    return accepted;
  } catch {
    return false;
  }
}
