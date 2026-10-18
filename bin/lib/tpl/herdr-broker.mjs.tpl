// herdr-broker.mjs — the narrow broker of the secure two-way Herdr channel
// (spec docs/specs/secure-herdr-channel.md §2–§3, build ticket #65). Host-side,
// imported by the generated tui.mts; runs in-process, sharing the TUI
// wrapper's teardown — no child process, no daemon (spec §3.1).
//
// The repo-owned forked extension inside the sandbox (endpoint-substitution-
// only diff; see the fork's header review gate) dials 127.0.0.1:<ephemeral>
// through colima's user-v2 gateway NAT, and this broker authenticates,
// allowlists, force-rewrites and forwards every frame upstream to herdr.sock.
// The container never holds a herdr.sock path or any herdr credential (spec
// §6); the only container env this adds is the run-scoped channel triple
// (HERDR_BROKER_ADDR / HERDR_BROKER_TOKEN / HERDR_CHANNEL_MARKER) — ADR-0002
// posture, rotation is structural (every TUI start re-keys, spec §3.3).
//
// Fail-closed (spec §3.2): no upstream socket path, no pane id, or a failed
// bind → startHerdrBroker resolves undefined and the broker never starts;
// the caller runs the scrape tier from t0. The bind is ALWAYS 127.0.0.1 on an
// ephemeral port (the gateway-addr bind premise was live-disproven in the
// prototype — EADDRNOTAVAIL — and 127.0.0.1 is strictly narrower). The
// container dials `dialHost` (192.168.5.2 under colima: Lima's gvproxy NATs
// the user-v2 gateway to host loopback), never a wider address. No 0.0.0.0,
// no LAN bind, ever.
//
// Authorization (spec §3.5): allowlist = pane.report_agent + pane.release_agent
// only; pane_id / source / agent are force-rewritten regardless of frame
// contents; `state` is validated against the enum (required on report frames);
// `seq` is rewritten AT FORWARD TIME on a per-source monotonic Date.now()
// stream — the fork's Date.now()*1000 seqs would otherwise permanently
// dominate the shared custom:pi-colima seq gate (a small-seq report after a
// high-seq one goes silently dead, ground-truth rule 3); agent_session_* /
// resume_argv are stripped (broker side of the double strip — the fork-side
// strip lives in the repo-owned fork; session/resume metadata is sole broker
// ownership, spec §4.3/ticket #66); a per-connection frame cap and a
// concurrent-connection cap ride along as hardening.
//
// Audit trail (spec §7): source identity is invisible in `agent list`, so
// every forward and every rejection goes through the caller's `log` — one
// line each. The formal audit format and tier-transition lines land with the
// observability ticket (#68).

import net from "node:net";
import crypto from "node:crypto";

export const HELLO_METHOD = "broker.hello";
export const ALLOWED_METHODS = new Set(["pane.report_agent", "pane.release_agent"]);
export const ALLOWED_STATES = new Set(["idle", "working", "blocked", "unknown"]);
export const STRIPPED_KEYS = ["agent_session_id", "agent_session_path", "resume_argv"];
export const DEFAULT_MAX_CONNECTIONS = 16;
export const DEFAULT_MAX_FRAMES_PER_CONNECTION = 128;

// 256-bit per-run channel token (spec §3.3) — minted fresh on every TUI
// start, delivered to the container only through the run's env (ADR-0002:
// run-scoped, never persisted, never inherited from the host env).
export function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

// Constant-time compare over string inputs. Length-unequal inputs compare
// against themselves first, so the failure of a short token costs the same
// digest work as a failure of a long one.
export function constantTimeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) {
    crypto.timingSafeEqual(ab, ab);
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

// Mechanical frame sanitizer (spec §3.5) — the pure heart of the broker:
// strip session/resume metadata, force pane/source/agent, rewrite seq via
// the caller's counter, validate `state` (refused: not in the enum; missing
// on a report frame when requireState is set — release frames carry none).
export function sanitizeReport(raw, { paneId, source, agent, nextSeq, requireState = false }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "params must be an object" };
  }
  const params = { ...raw };
  for (const key of STRIPPED_KEYS) delete params[key];
  params.pane_id = paneId; // the TUI's pane, whatever the frame claimed
  params.source = source; // container frames cannot forge another source
  params.agent = agent;
  params.seq = nextSeq(); // forward-time rewrite, per-source monotonic
  if ("state" in params) {
    if (!ALLOWED_STATES.has(params.state)) {
      return { ok: false, reason: `bad state ${JSON.stringify(params.state)}` };
    }
  } else if (requireState) {
    return { ok: false, reason: "report frame requires state" };
  }
  return { ok: true, params };
}

// Bind + listen (returns a Promise: the fail-closed decision must be known
// BEFORE the container boots, so the caller awaits it and bakes the channel
// env only for a broker that actually came up).
// Resolves { port, addr, token, stop } — addr is what the container dials
// (dialHost:port, baked as HERDR_BROKER_ADDR; the fork parses it explicitly).
export function startHerdrBroker(options) {
  const {
    socketPath, // upstream herdr.sock (host-side); missing → fail closed
    paneId, // the TUI's pane; every frame is rewritten to it
    source = "custom:pi-colima",
    agent = "pi",
    dialHost = "192.168.5.2",
    maxConnections = DEFAULT_MAX_CONNECTIONS,
    maxFramesPerConnection = DEFAULT_MAX_FRAMES_PER_CONNECTION,
    log = () => {},
  } = options || {};

  return new Promise((resolve) => {
    if (!socketPath || !paneId) {
      log(
        "FAIL CLOSED: need HERDR_SOCKET_PATH and a pane id — broker not started; scrape tier runs from t0 (spec §3.2)",
      );
      resolve(undefined);
      return;
    }

    const token = generateToken();
    let lastSeq = 0;
    // Monotonic per-source seq on the Date.now() scale: strictly increasing
    // even for frames forwarded within the same millisecond (ground-truth
    // rule 3 — herdr silently drops equal/small seqs).
    const nextSeq = () => {
      lastSeq = Math.max(lastSeq + 1, Date.now());
      return lastSeq;
    };

    const connections = new Set();

    function rejectWith(client, reqId, code, message) {
      client.write(
        `${JSON.stringify({ id: reqId ?? "?", error: { code, ...(message ? { message } : {}) } })}\n`,
      );
    }

    function handleHello(line, client) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        client.destroy();
        return false;
      }
      if (req?.method !== HELLO_METHOD || !constantTimeEqual(req?.params?.token, token)) {
        log(`REJECTED connection (bad token) id=${req?.id ?? "?"}`);
        rejectWith(client, req?.id, "unauthorized");
        client.destroy();
        return false;
      }
      log(`connection authenticated id=${req.id}`);
      client.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
      return true;
    }

    // One fresh upstream connection per forwarded frame (the prototype's
    // proven shape): write the rewritten frame, relay herdr's first response
    // line verbatim — the fork's any-response-resolves semantics get real
    // acks for free (spec §3.4). An upstream error resolves with a
    // synthesized error frame and a logged line (the ladder's engage signal
    // #1 hangs off this — ticket #67).
    function forwardUpstream(frame) {
      return new Promise((resolveFrame) => {
        let done = false;
        const finish = (line) => {
          if (done) return;
          done = true;
          clearTimeout(guard);
          try {
            up.destroy();
          } catch {
            /* already gone */
          }
          resolveFrame(line);
        };
        const guard = setTimeout(() => finish(""), 5000);
        guard.unref?.();
        const up = net.createConnection(socketPath);
        up.on("error", (e) => {
          log(`upstream dial FAILED (${e.code || e.message}) — relaying error frame`);
          finish(
            `${JSON.stringify({ id: frame?.id ?? "?", error: { code: "upstream_failed", message: String(e.code || e.message) } })}\n`,
          );
        });
        up.on("connect", () => up.write(`${JSON.stringify(frame)}\n`));
        let buf = "";
        up.on("data", (d) => {
          buf += d.toString();
          const nl = buf.indexOf("\n");
          if (nl < 0) return;
          finish(buf.slice(0, nl + 1));
        });
        up.on("end", () => finish(""));
      });
    }

    async function handleRequest(line, client, frames) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        log(`REJECTED unparseable frame ${frames} — closing`);
        client.destroy();
        return;
      }
      const method = req?.method;
      if (!ALLOWED_METHODS.has(method)) {
        log(`REJECTED ${method ?? "(no method)"} (disallowed) id=${req?.id ?? "?"}`);
        rejectWith(client, req?.id, "method_not_allowed");
        return;
      }
      const result = sanitizeReport(req?.params, {
        paneId,
        source,
        agent,
        nextSeq,
        requireState: method === "pane.report_agent",
      });
      if (!result.ok) {
        log(`REJECTED ${method} (invalid: ${result.reason}) id=${req?.id ?? "?"}`);
        rejectWith(client, req?.id, "invalid", result.reason);
        return;
      }
      log(
        `-> ${method} state=${result.params.state ?? "-"} seq=${result.params.seq} pane=${paneId}`,
      );
      const resp = await forwardUpstream({ ...req, params: result.params });
      if (resp) client.write(resp);
    }

    function onConnection(client) {
      if (connections.size >= maxConnections) {
        log(`REJECTED connection: concurrent-connection cap (${maxConnections})`);
        client.destroy();
        return;
      }
      connections.add(client);
      client.on("close", () => connections.delete(client));
      client.on("error", () => {
        /* the client is fire-and-forget; error events are its problem */
      });
      let buf = "";
      let frames = 0;
      let authed = false;
      client.on("data", (chunk) => {
        buf += chunk.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          if (!authed) {
            // First frame on every connection must be the authenticated
            // hello; anything else is a rogue client (spec §3.3).
            if (!handleHello(line, client)) return;
            authed = true;
            continue;
          }
          frames += 1;
          if (frames > maxFramesPerConnection) {
            log(`REJECTED frame ${frames}: per-connection cap (${maxFramesPerConnection}) — closing`);
            rejectWith(client, "cap", "cap_exceeded");
            client.destroy();
            return;
          }
          void handleRequest(line, client, frames);
        }
      });
    }

    const server = net.createServer(onConnection);
    server.unref(); // a listening broker must never keep the TUI process alive on its own
    server.on("error", (e) => {
      log(
        `FAIL CLOSED: bind 127.0.0.1 failed: ${e.code || e.message} — broker not started; scrape tier runs from t0 (spec §3.2)`,
      );
      resolve(undefined);
    });
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      log(`listening on 127.0.0.1:${port} (pane ${paneId}, upstream ${socketPath})`);
      resolve({
        port,
        addr: `${dialHost}:${port}`, // baked as HERDR_BROKER_ADDR; the fork dials this
        token,
        stop: () => {
          try {
            server.close();
          } catch {
            /* already closed */
          }
          for (const client of connections) {
            try {
              client.destroy();
            } catch {
              /* already gone */
            }
          }
        },
      });
    });
  });
}
