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
// the pi event wiring, state vocabulary, queueing and the two-strike
// fire-and-forget dial are byte-identical to official. The entire diff, item
// by item:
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
//      the dial and keeps the marker ok (§5.4).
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
// the diff is the review gate.
// ─────────────────────────────────────────────────────────────────────────────

import net from "node:net";
import fs from "node:fs";

const HERDR_ENV = process.env.HERDR_ENV;
const brokerAddr = process.env.HERDR_BROKER_ADDR; // diff item 1: "host:port"
const brokerToken = process.env.HERDR_BROKER_TOKEN;
const markerPath = process.env.HERDR_CHANNEL_MARKER;
const paneId = process.env.HERDR_PANE_ID;
const debugPath = process.env.HERDR_FORK_DEBUG; // diff item 5: opt-in debug log on the bind mount
const source = "custom:pi-colima"; // nominative: the broker force-rewrites source

// Diff item 5 (spec §7, ticket #68): the prototype's diagnostic channel,
// off by default — unset HERDR_FORK_DEBUG means no write path, and debug()
// never runs. One line per load/state-change/dial/marker-write; failures
// and the token value never land here.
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
    /* diagnostics never crash pi */
  }
}

// Channel marker (diff item 4): health surface readable from both sides of
// the boundary. Exactly one write per transition; failures never crash pi.
// The write is one of the fork debug log's audited events (diff item 5).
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

function sendRequestAttempt(request: unknown, timeoutMs: number): Promise<boolean> {
  if (!enabled()) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    let done = false;
    let dialNote = "timeout"; // why a dial failed, for its one debug line
    let frameBuf = ""; // diff item 6: NDJSON frames accumulated across reads
    let acked = false; // a broker-accepted ack (hello result / relayed result) was seen
    let resolveQueued = false; // the deferred delivered resolution is pending
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = (delivered: boolean) => {
      if (done) return;
      done = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      socket.destroy();
      if (delivered && markerDead) {
        markerDead = false;
        writeMarker("ok");
      }
      // diff item 5: one line per dial — every attempt, either outcome.
      debug(`dial ${host}:${port} ${delivered ? "ok" : `fail (${dialNote})`}`);
      resolve(delivered);
    };

    // diff item 1: explicit host:port parse — never pass the raw string to
    // net.createConnection (a bare string is a unix path).
    const sep = brokerAddr!.lastIndexOf(":");
    const host = brokerAddr!.slice(0, sep);
    const port = Number(brokerAddr!.slice(sep + 1));
    const socket = net.createConnection({ host, port });
    socket.on("error", (e) => {
      dialNote = (e as Error).message || "error";
      finish(false);
    });
    socket.on("connect", () => {
      dialNote = "closed";
      // diff item 2: hello auth pipelined ahead of the native frame on the
      // same dial; the broker reads hello, verifies, then the request.
      socket.write(
        `${JSON.stringify({
          id: `hello:${Date.now()}`,
          method: "broker.hello",
          params: { token: brokerToken, pane_hint: paneId },
        })}\n`,
      );
      socket.write(`${JSON.stringify(request)}\n`);
    });
    // diff item 6 (#115): classify the frames, don't count bytes. The broker
    // answers hello with `{id, result}` or `{id, error:{code}}`, and relays
    // herdr's first response line verbatim — any `error` member means this
    // report was NOT accepted (rejected hello, disallowed method, invalid
    // report, upstream error), so the dial fails and the retry ladder
    // engages. A `result` member means the broker accepted so far; the
    // resolution is deferred one tick so an error frame arriving in the
    // same batch (hello ack + request error are written back-to-back) or in
    // the immediately following read still wins.
    socket.on("data", (chunk) => {
      frameBuf += chunk.toString();
      let nl;
      while ((nl = frameBuf.indexOf("\n")) >= 0) {
        const line = frameBuf.slice(0, nl);
        frameBuf = frameBuf.slice(nl + 1);
        if (!line.trim()) continue;
        let frame: { error?: { code?: string }; result?: unknown } | undefined;
        try {
          frame = JSON.parse(line);
        } catch {
          continue; // not a frame — keep accumulating for a parseable one
        }
        if (frame && typeof frame === "object" && "error" in frame) {
          dialNote = `rejected (${frame.error?.code ?? "error"})`;
          finish(false);
          return;
        }
        if (frame && typeof frame === "object" && "result" in frame) {
          acked = true;
        }
      }
      if (acked && !done && !resolveQueued) {
        resolveQueued = true;
        setImmediate(() => finish(true));
      }
    });
    socket.on("end", () => finish(false));
    timeout = setTimeout(() => finish(false), timeoutMs);
    timeout.unref?.();
  });
}

async function sendRequest(request: unknown): Promise<void> {
  // two-strike fire-and-forget dial: unchanged from official (500ms + 1500ms).
  if (await sendRequestAttempt(request, 500)) {
    return;
  }
  if (await sendRequestAttempt(request, 1500)) {
    return;
  }
  // diff item 4: second consecutive failed dial → one "dead" write.
  if (!markerDead) {
    markerDead = true;
    writeMarker("dead");
  }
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

// diff item 3: bare state frame — no session ref merge, no
// pane.report_agent_session anywhere (sole broker ownership).
function sendState(state: AgentState, message?: string, seq = nextReportSeq()): Promise<void> {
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
      await sendState(next.state, next.message, next.seq);
    }
  } finally {
    sendInFlight = false;
    if (queuedState) {
      void drainStateQueue();
    }
  }
}

export default function (pi) {
  if (!enabled()) {
    // diff item 5: the load line fires whether or not the channel is on —
    // a DISABLED line in the opt-in debug log is itself the diagnosis
    // (values shown as set/UNSET; the token's value is never logged).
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

  pi.events.on("herdr:blocked", (data) => {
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
  });

  pi.on("session_start", async (event, ctx) => {
    // TUI only: RPC/JSON/print modes are headless (no PTY herdr can display),
    // and RPC still reports hasUI=true, so mode is the reliable gate.
    if (ctx?.mode !== "tui") {
      debug(`session_start mode=${ctx?.mode} — not TUI, inert`);
      return;
    }
    rootSession = true;
    // diff item 3: no session-ref reporting here — the broker owns it (§4.3).
    // A reload can replace this extension mid-run without emitting another agent_start.
    agentActive = ctx?.isIdle?.() === false;
    publishState(true);
  });

  pi.on("agent_start", (_event, ctx) => {
    if (!rootSession) {
      return;
    }
    agentActive = true;
    publishState();
  });

  pi.on("agent_settled", (_event, ctx) => {
    if (!rootSession || ctx?.isIdle?.() !== true) {
      return;
    }

    agentActive = false;
    publishState();
  });
}
