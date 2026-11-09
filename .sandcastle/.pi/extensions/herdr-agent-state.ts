// installed by herdr
// managed by herdr; reinstalling or updating the integration overwrites this file.
// add custom hooks/plugins beside this file instead of editing it.
// HERDR_INTEGRATION_ID=pi
// HERDR_INTEGRATION_VERSION=9
// @ts-nocheck
//
// ─────────────────────────────────────────────────────────────────────────────
// REPO-OWNED FORK — review gate (spec docs/specs/secure-herdr-channel.md
// §3.4–§3.6 and §8 criterion 4; build ticket #65).
//
// Base: the official `herdr integration install pi` extension, version pinned
// by HERDR_INTEGRATION_VERSION above. The diff vs official is TRANSPORT-ONLY:
// the pi event wiring, state vocabulary and queueing are byte-identical to
// official, and the two-strike fire-and-forget dial keeps official's semantics
// over a body restructured for this repo's complexity gate. The entire diff:
//
//   1. ENDPOINT SUBSTITUTION: HERDR_BROKER_ADDR ("host:port") replaces the
//      HERDR_SOCKET_PATH unix-socket endpoint. The address is parsed
//      EXPLICITLY — a bare string to net.createConnection is a unix path,
//      not host:port (prototype kit v3 lesson).
//   2. HELLO AUTH: every connection carries a `broker.hello` frame first
//      (per-run HERDR_BROKER_TOKEN, pipelined ahead of the native frame);
//      the broker constant-time-compares it and closes on mismatch
//      (spec §3.3). The container holds herdr's socket never — only this
//      run-scoped pair of env vars.
//   3. SESSION-REF STRIP (fork side of the double strip, spec §3.5): no
//      pane.report_agent_session and no agent_session_id / agent_session_path
//      on any frame — session/resume metadata is sole broker ownership
//      (spec §4.3; the broker constructs and reports it, ticket #66).
//   4. CHANNEL MARKER: "dead <ts>" written exactly once on the second
//      consecutive failed dial, flipped to "ok <ts>" on the first
//      successful redial, to HERDR_CHANNEL_MARKER on the shared bind mount
//      (spec §5.2 — the one cross-boundary signal a dead channel can still
//      emit; the degraded ladder, ticket #67, consumes it).
//   5. FORK DEBUG LOG (opt-in, spec §7, build ticket #68): when
//      HERDR_FORK_DEBUG names a file (a path on the shared bind mount),
//      the prototype's diagnostic channel writes one line per
//      load/state-change/dial/marker-write; unset, debug() is a no-op and
//      not one byte is written anywhere. The channel token is never
//      logged.
//   6. DELIVERED MEANS BROKER-ACCEPTED (#115): the dial resolves on parsed
//      frames, not on any byte — an error frame (unauthorized hello,
//      method_not_allowed, invalid report, upstream error relayed verbatim)
//      resolves the dial as FAILED with its code in the debug line, so the
//      retry and the dead marker engage; ack frames (hello result, relayed
//      upstream result) resolve delivered once the chunk is drained. The
//      resolution is deferred one tick so an error frame racing in the same
//      or the next read still wins. A held frame (broker paused, §5.3)
//      never answers — the hello ack is the redial success that resolves
//      the dial and keeps the marker ok (§5.4). Its body is restructured seams
//      (endpoint/frames/settle) over these official semantics.
//
// Unchanged on purpose: seq = Date.now()*1000 (the broker rewrites seq at
// forward time on its own per-source monotonic Date.now() stream — ground-
// truth rule 3); the source string is nominative (the broker force-rewrites
// pane/source/agent regardless of frame contents); frames stay herdr's
// native newline-delimited JSON, byte-compatible over TCP (spec §3.4).
//
// Sync duty (spec §3.6, fog item in §10): when the upstream integration
// version bumps (header above this block), re-derive this copy from a fresh
// `herdr integration install pi` and re-apply ONLY the six items above —
// the diff is the review gate. A re-derivation must keep item 6's body
// restructured; reverting it to upstream's single closure re-opens #459.
// ─────────────────────────────────────────────────────────────────────────────

import net from "node:net";
import fs from "node:fs";

const HERDR_ENV = process.env.HERDR_ENV;
const brokerAddr = process.env.HERDR_BROKER_ADDR;
const brokerToken = process.env.HERDR_BROKER_TOKEN;
const markerPath = process.env.HERDR_CHANNEL_MARKER;
const paneId = process.env.HERDR_PANE_ID;
const debugPath = process.env.HERDR_FORK_DEBUG;
const source = "custom:pi-colima";

let debugReady = false;
function debug(line: string): void {
  if (!debugPath) return;
  try {
    if (!debugReady) {
      fs.mkdirSync(debugPath.replace(/\/[^/]*$/, "") || ".", { recursive: true });
      debugReady = true;
    }
    fs.appendFileSync(debugPath, `${Date.now()} ${line}\n`);
  } catch {
  }
}

function writeMarker(state: string): void {
  if (!markerPath) return;
  try {
    fs.writeFileSync(markerPath, `${state} ${Date.now()}\n`);
    debug(`marker ${state}`);
  } catch (e) {
    debug(`marker write FAILED ${(e as Error).message}`);
  }
}

let markerDead = false;

function enabled() {
  return HERDR_ENV === "1" && !!brokerAddr && !!brokerToken && !!paneId;
}

type BrokerFrame = { error?: { code?: string }; result?: unknown };

function brokerFrame(line: string): BrokerFrame | undefined {
  try {
    const frame: unknown = JSON.parse(line);
    return frame && typeof frame === "object" ? (frame as BrokerFrame) : undefined;
  } catch {
    return undefined;
  }
}

function frameOutcome(frame: BrokerFrame): "rejected" | "ack" | null {
  if ("error" in frame) return "rejected";
  if ("result" in frame) return "ack";
  return null;
}

function dialEndpoint(): { host: string; port: number } {
  const addr = brokerAddr ?? "";
  const sep = addr.lastIndexOf(":");
  return { host: addr.slice(0, sep), port: Number(addr.slice(sep + 1)) };
}

function writeHello(socket: net.Socket, request: unknown): void {
  socket.write(
    `${JSON.stringify({
      id: `hello:${Date.now()}`,
      method: "broker.hello",
      params: { token: brokerToken, pane_hint: paneId },
    })}\n`,
  );
  socket.write(`${JSON.stringify(request)}\n`);
}

function readFrames(buffer: string): { frames: BrokerFrame[]; rest: string } {
  const frames: BrokerFrame[] = [];
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const frame = brokerFrame(line);
    if (frame !== undefined) frames.push(frame);
  }
  return { frames, rest };
}

function flipMarkerOnSuccess(): void {
  if (!markerDead) return;
  markerDead = false;
  writeMarker("ok");
}

type DialState = {
  done: boolean;
  note: string;
  buf: string;
  acked: boolean;
  resolveQueued: boolean;
  socket: net.Socket;
  timeout?: ReturnType<typeof setTimeout>;
};

function settleDial(
  dial: DialState,
  where: string,
  resolve: (delivered: boolean) => void,
  delivered: boolean,
): void {
  if (dial.done) return;
  dial.done = true;
  if (dial.timeout) {
    clearTimeout(dial.timeout);
  }
  dial.socket.destroy();
  if (delivered) {
    flipMarkerOnSuccess();
  }
  debug(`dial ${where} ${delivered ? "ok" : `fail (${dial.note})`}`);
  resolve(delivered);
}

function drainFrames(dial: DialState, settle: (delivered: boolean) => void, chunk: Buffer): void {
  const { frames, rest } = readFrames(dial.buf + chunk.toString());
  dial.buf = rest;
  for (const frame of frames) {
    const outcome = frameOutcome(frame);
    if (outcome === "rejected") {
      dial.note = `rejected (${frame.error?.code ?? "error"})`;
      settle(false);
      return;
    }
    if (outcome === "ack") {
      dial.acked = true;
    }
  }
  if (dial.acked && !dial.done && !dial.resolveQueued) {
    dial.resolveQueued = true;
    setImmediate(() => settle(true));
  }
}

function sendRequestAttempt(request: unknown, timeoutMs: number): Promise<boolean> {
  if (!enabled()) {
    return Promise.resolve(true);
  }

  const { host, port } = dialEndpoint();
  const socket = net.createConnection({ host, port });

  return new Promise((resolve) => {
    const dial: DialState = {
      done: false,
      note: "timeout",
      buf: "",
      acked: false,
      resolveQueued: false,
      socket,
    };
    const settle = (delivered: boolean) => settleDial(dial, `${host}:${port}`, resolve, delivered);

    socket.on("error", (e) => {
      dial.note = (e as Error).message || "error";
      settle(false);
    });
    socket.on("connect", () => {
      dial.note = "closed";
      writeHello(socket, request);
    });
    socket.on("data", (chunk) => drainFrames(dial, settle, chunk));
    socket.on("end", () => settle(false));
    dial.timeout = setTimeout(() => settle(false), timeoutMs);
    dial.timeout.unref?.();
  });
}

async function sendRequest(request: unknown): Promise<boolean> {
  if (await sendRequestAttempt(request, 500)) {
    return true;
  }
  return sendRequestAttempt(request, 1500);
}

type AgentState = "working" | "blocked" | "idle";

type QueuedState = {
  state: AgentState;
  message?: string;
  seq: number;
};

let reportSeq = Date.now() * 1000;

function nextReportSeq(): number {
  reportSeq += 1;
  return reportSeq;
}

function sendState(state: AgentState, message?: string, seq = nextReportSeq()): Promise<boolean> {
  return sendRequest({
    id: `${source}:${Date.now()}:${Math.random().toString(36).slice(2)}`,
    method: "pane.report_agent",
    params: {
      pane_id: paneId,
      source,
      agent: "pi",
      state,
      message,
      seq,
    },
  });
}

let sendInFlight = false;
let queuedState: QueuedState | undefined;

function queueState(state: AgentState, message?: string): void {
  queuedState = { state, message, seq: nextReportSeq() };
  if (!sendInFlight) {
    void drainStateQueue();
  }
}

async function drainStateQueue(): Promise<void> {
  if (sendInFlight) {
    return;
  }

  sendInFlight = true;
  try {
    while (queuedState) {
      const next = queuedState;
      queuedState = undefined;
      if (!(await sendState(next.state, next.message, next.seq)) && !markerDead) {
        markerDead = true;
        writeMarker("dead");
      }
    }
  } finally {
    sendInFlight = false;
    if (queuedState) {
      void drainStateQueue();
    }
  }
}

export default function herdrAgentState(pi) {
  if (!enabled()) {
    debug(
      `DISABLED env=${HERDR_ENV} addr=${brokerAddr ? "set" : "UNSET"} token=${brokerToken ? "set" : "UNSET"} pane=${paneId ? "set" : "UNSET"}`,
    );
    return;
  }
  debug(`loaded (pane ${paneId}, broker ${brokerAddr})`);

  let agentActive = false;
  let blockedCount = 0;
  let blockedMessage: string | undefined;
  let lastState: AgentState | undefined;
  let lastMessage: string | undefined;
  let rootSession = false;

  function desiredState() {
    if (blockedCount > 0) {
      return { state: "blocked" as const, message: blockedMessage };
    }
    if (agentActive) {
      return { state: "working" as const, message: undefined };
    }
    return { state: "idle" as const, message: undefined };
  }

  function publishState(force = false) {
    const next = desiredState();
    if (!force && next.state === lastState && next.message === lastMessage) {
      return;
    }
    lastState = next.state;
    lastMessage = next.message;
    debug(`state -> ${next.state}${next.message ? ` (${next.message})` : ""}`);
    queueState(next.state, next.message);
  }

  function onBlocked(data) {
    if (!rootSession) {
      return;
    }
    if (!data?.active) {
      blockedCount = Math.max(0, blockedCount - 1);
      if (blockedCount === 0) {
        blockedMessage = undefined;
      }
      publishState();
      return;
    }

    blockedCount += 1;
    blockedMessage = data.label;
    publishState();
  }

  async function onSessionStart(event, ctx) {
    if (ctx?.mode !== "tui") {
      debug(`session_start mode=${ctx?.mode} — not TUI, inert`);
      return;
    }
    rootSession = true;
    agentActive = ctx?.isIdle?.() === false;
    publishState(true);
  }

  function onAgentStart(_event, ctx) {
    if (!rootSession) {
      return;
    }
    agentActive = true;
    publishState();
  }

  function onAgentSettled(_event, ctx) {
    if (!rootSession || ctx?.isIdle?.() !== true) {
      return;
    }

    agentActive = false;
    publishState();
  }

  pi.events.on("herdr:blocked", onBlocked);
  pi.on("session_start", onSessionStart);
  pi.on("agent_start", onAgentStart);
  pi.on("agent_settled", onAgentSettled);
}
