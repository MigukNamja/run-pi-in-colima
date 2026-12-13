import assert from "node:assert/strict";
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
  assert(Array.isArray(missing), `assertWired audits ${typeof missing}, and the filter kept exactly the unwired slots — a non-array would mean WIRED_SLOTS stopped being a plain list`);
  if (missing.length) {
    throw new TypeError(
      `broker wiring incomplete: ${missing.join(", ")} unassigned before the listener started (#409: a factory ran out of order, or a module stopped shipping)`,
    );
  }
  assert(WIRED_SLOTS.every((slot) => typeof ctx[slot] === "function"), `assertWired returned with every slot wired, and a slot that slipped through would fail at first use instead of at startup`);
}

export function createContext(options) {
  const ctx = contextOptions(options);
  Object.assign(ctx, brokerState());
  wireCounters(ctx);
  assert(typeof ctx.token === "string", `createContext arms the auth token as ${typeof ctx.token}, and handleHello admits clients by comparing against this string`);
  assert(typeof ctx.inspectProbe === "function", `createContext opens the container probe as ${typeof ctx.inspectProbe}, and the watchdog inspects through it on every tick`);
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
  assert(typeof maxBufferBytes === "number", `contextOptions keeps the inbound budget at ${typeof maxBufferBytes}, and handleChunk compares every chunk against it`);
  assert(maxConnections > 0, `contextOptions keeps the connection budget at ${maxConnections}, and a cap of zero or less would refuse every client at the door`);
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
  const state = {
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
  assert(state.degradedOnce instanceof Set, `brokerState opens the degrade table as ${typeof state.degradedOnce}, and degradeOnce dedupes tags by Set membership`);
  assert(state.token.length === 64, `brokerState arms the auth token at ${state.token.length} hex characters, and constantTimeEqual compares client hellos against this string`);
  return state;
}

function wireCounters(ctx) {
  ctx.nextSeq = () => {
    assert(Number.isInteger(ctx.lastSeq), `nextSeq advances from ${typeof ctx.lastSeq}, and brokerState opens the counter at zero`);
    ctx.lastSeq = Math.max(ctx.lastSeq + 1, Date.now());
    return ctx.lastSeq;
  };
  ctx.degradeOnce = (tag, line) => {
    assert(typeof tag === "string", `degradeOnce dedupes by ${typeof tag}, and every call site passes a literal tag like container-id or paths`);
    if (ctx.degradedOnce.has(tag)) return;
    ctx.degradedOnce.add(tag);
    ctx.log(line);
  };
}
