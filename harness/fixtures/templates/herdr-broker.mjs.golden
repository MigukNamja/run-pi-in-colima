import assert from "node:assert/strict";
import { createContext } from "./herdr-broker-context.mjs";
import { startResumeLeg } from "./herdr-broker-session-meta.mjs";
import { startWatchdog } from "./herdr-broker-watchdog.mjs";
import { attachUpstream } from "./herdr-broker-upstream.mjs";
import { attachPauseGate } from "./herdr-broker-pause.mjs";
import { attachAuth } from "./herdr-broker-auth.mjs";
import { attachRequestGate } from "./herdr-broker-request.mjs";
import { attachConnectionHandler } from "./herdr-broker-connection.mjs";
import { startListener } from "./herdr-broker-listen.mjs";

export {
  ALLOWED_METHODS,
  ALLOWED_STATES,
  CONTAINER_INSPECT_TIMEOUT_MS,
  CONTAINER_REMOVAL_POLL_MS,
  CONTAINER_SESSION_DIR,
  DEFAULT_MAX_BUFFER_BYTES,
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_MAX_FRAMES_PER_CONNECTION,
  HELLO_METHOD,
  RESUME_HINT,
  STRIPPED_KEYS,
  UPSTREAM_TIMEOUT_MS,
  constantTimeEqual,
  errorFrameLine,
  generateToken,
} from "./herdr-broker-wire.mjs";
export { buildResumeArgv, resumeArgvRejection, sessionPaths, sessionPrefixHolds } from "./herdr-broker-resume.mjs";
export { sanitizeReport } from "./herdr-broker-report.mjs";
export { classifyInspectOutcome } from "./herdr-broker-inspect.mjs";

export function startHerdrBroker(options) {
  const opts = options || {};
  assert(typeof options === "object" || options === undefined, `startHerdrBroker builds from ${typeof options}, and every caller hands it the options object the CLI assembled`);
  assert(typeof opts.socketPath === "string" || opts.socketPath === undefined, `startHerdrBroker listens on ${JSON.stringify(opts.socketPath)}, and a missing path fails closed before anything is wired`);
  return new Promise((resolve) => {
    if (!opts.socketPath || !opts.paneId) {
      const log = opts.log ?? (() => {});
      log(
        "FAIL CLOSED: need HERDR_SOCKET_PATH and a pane id — broker not started; scrape tier runs from t0 (spec §3.2)",
      );
      resolve(undefined);
      return;
    }
    const ctx = createContext(opts);
    startResumeLeg(ctx);
    startWatchdog(ctx);
    attachUpstream(ctx);
    attachPauseGate(ctx);
    attachAuth(ctx);
    attachRequestGate(ctx);
    attachConnectionHandler(ctx);
    startListener(ctx, resolve);
  });
}
