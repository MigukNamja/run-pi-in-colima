// installed by herdr
// managed by herdr; reinstalling or updating the integration overwrites this file.
// add custom hooks/plugins beside this file instead of editing it.
// HERDR_INTEGRATION_ID=pi
// HERDR_INTEGRATION_VERSION=9
// @ts-nocheck
//
// ══════════════════════════════════════════════════════════════════════
//  PROTOTYPE (throwaway spike, never merge) — secure-channel fork
//  Base: official herdr-agent-state.ts v9. Diff vs official:
//   1. Endpoint substitution: HERDR_BROKER_ADDR (host:port) instead of
//      the unix herdr.sock (HERDR_SOCKET_PATH is unset in the container).
//   2. Per-connection hello: first frame carries the per-run token;
//      the broker rejects and closes on mismatch (constant-time compare).
//   3. Session/resume metadata STRIPPED: no report_agent_session, no
//      agent_session_id/path on any frame — broker sole ownership.
//   4. Channel-state marker: on dial failure writes "dead", on recovery
//      writes "ok", to $HERDR_CHANNEL_MARKER (shared bind mount) — the
//      cross-boundary signal a dead channel can still emit.
//  Unchanged: all pi event wiring (working/blocked/idle), queueing,
//  500ms+1500ms fire-and-forget dial, seq = Date.now()*1000 (broker
//  rewrites seq at forward time — see broker.mjs note).
// ══════════════════════════════════════════════════════════════════════

import net from "node:net";
import fs from "node:fs";

const HERDR_ENV = process.env.HERDR_ENV;
const brokerAddr = process.env.HERDR_BROKER_ADDR; // host:port, replaces socketPath
const brokerToken = process.env.HERDR_BROKER_TOKEN;
const markerPath = process.env.HERDR_CHANNEL_MARKER;
const paneId = process.env.HERDR_PANE_ID;
const debugPath = process.env.HERDR_FORK_DEBUG; // PROTOTYPE: file log on the bind mount
const source = "custom:pi-colima";

function debug(line: string): void {
  if (!debugPath) return;
  try {
    fs.appendFileSync(debugPath, `${Date.now()} ${line}\n`);
  } catch {}
}

function enabled() {
  return HERDR_ENV === "1" && !!brokerAddr && !!brokerToken && !!paneId;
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

function sendRequestAttempt(request: unknown, timeoutMs: number): Promise<boolean> {
  if (!enabled()) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    let done = false;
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
      resolve(delivered);
    };

    // v3 bug: a plain string to net.createConnection is a UNIX PATH, not
    // host:port — parse explicitly (the official extension passes a path, so
    // its string form was correct there; ours is not).
    const sep = brokerAddr!.lastIndexOf(":");
    const host = brokerAddr!.slice(0, sep);
    const port = Number(brokerAddr!.slice(sep + 1));
    const socket = net.createConnection({ host, port });
    socket.on("error", (e) => {
      debug(`dial ${host}:${port} error ${(e as Error).message}`);
      finish(false);
    });
    socket.on("connect", () => {
      // hello first (token auth), then the native frame — pipelined on one
      // connection; the broker reads hello, validates, then the request.
      socket.write(
        `${JSON.stringify({
          id: `hello:${Date.now()}`,
          method: "broker.hello",
          params: { token: brokerToken, pane_hint: paneId },
        })}\n`,
      );
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on("data", () => finish(true));
    socket.on("end", () => finish(false));
    timeout = setTimeout(() => finish(false), timeoutMs);
    timeout.unref?.();
  });
}

async function sendRequest(request: unknown): Promise<void> {
  if (await sendRequestAttempt(request, 500)) {
    return;
  }
  if (await sendRequestAttempt(request, 1500)) {
    return;
  }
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
    // session ref reporting stripped: broker sole ownership of session/resume
    agentActive = ctx?.isIdle?.() === false;
    publishState(true);
  });

  pi.on("agent_start", (_event, _ctx) => {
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
