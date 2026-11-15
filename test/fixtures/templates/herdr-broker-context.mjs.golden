import {
  CONTAINER_REMOVAL_POLL_MS,
  CONTAINER_SESSION_DIR,
  DEFAULT_MAX_BUFFER_BYTES,
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_MAX_FRAMES_PER_CONNECTION,
  UPSTREAM_TIMEOUT_MS,
  generateToken,
} from "./herdr-broker-wire.mjs";
import { inspectContainerOnce } from "./herdr-broker-inspect.mjs";

export const WIRED_SLOTS = [
  "log",
  "nextSeq",
  "degradeOnce",
  "rejectWith",
  "rejectAndClose",
  "handleHello",
  "handleRequest",
  "forwardAllowed",
  "refuseHeld",
  "reportSessionMeta",
  "pause",
  "resume",
  "onConnection",
  "watchdogTick",
  "stop",
  "rebind",
];

export function assertWired(ctx) {
  const missing = WIRED_SLOTS.filter((slot) => typeof ctx[slot] !== "function");
  if (missing.length) {
    throw new TypeError(
      `broker wiring incomplete: ${missing.join(", ")} unassigned before the listener started (#409: a factory ran out of order, or a module stopped shipping)`,
    );
  }
}

export function createContext(options) {
  const ctx = contextOptions(options);
  Object.assign(ctx, brokerState());
  wireCounters(ctx);
  return ctx;
}

function contextOptions(options) {
  const {
    socketPath,
    paneId,
    source = "custom:pi-colima",
    agent = "pi",
    dialHost = "192.168.5.2",
    sessionsDir,
    containerIdPath,
    containerSessionDir = CONTAINER_SESSION_DIR,
    term,
    colorterm,
    sessionPollMs = 2000,
    containerRemovalPollMs = CONTAINER_REMOVAL_POLL_MS,
    inspectContainer,
    maxConnections = DEFAULT_MAX_CONNECTIONS,
    maxFramesPerConnection = DEFAULT_MAX_FRAMES_PER_CONNECTION,
    maxBufferBytes = DEFAULT_MAX_BUFFER_BYTES,
    upstreamTimeoutMs = UPSTREAM_TIMEOUT_MS,
    onUpstreamFailure,
    log = () => {},
  } = options || {};
  return {
    socketPath,
    paneId,
    source,
    agent,
    dialHost,
    sessionsDir,
    containerIdPath,
    containerSessionDir,
    term,
    colorterm,
    sessionPollMs,
    containerRemovalPollMs,
    maxConnections,
    maxFramesPerConnection,
    maxBufferBytes,
    upstreamTimeoutMs,
    onUpstreamFailure,
    log,
    inspectProbe: inspectContainer ?? inspectContainerOnce,
  };
}

function brokerState() {
  return {
    token: generateToken(),
    lastSeq: 0,
    connections: new Set(),
    paused: false,
    pauseGen: 0,
    held: null,
    resumeEnabled: false,
    sessionTimer: null,
    paneHeld: false,
    observedSession: null,
    reportedSession: null,
    metaInFlight: false,
    degradedOnce: new Set(),
    watchdogTimer: null,
    watchdogCapturedId: null,
    watchdogConfirmed: false,
    watchdogStrikes: 0,
    watchdogProbeInFlight: false,
    watchdogDone: false,
    server: null,
    resolved: false,
    listening: false,
    boundPort: 0,
  };
}

function wireCounters(ctx) {
  ctx.nextSeq = () => {
    ctx.lastSeq = Math.max(ctx.lastSeq + 1, Date.now());
    return ctx.lastSeq;
  };
  ctx.degradeOnce = (tag, line) => {
    if (ctx.degradedOnce.has(tag)) return;
    ctx.degradedOnce.add(tag);
    ctx.log(line);
  };
}
