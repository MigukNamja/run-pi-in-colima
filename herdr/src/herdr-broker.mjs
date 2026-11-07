
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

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
const TERMINAL_ENV = /^[A-Za-z0-9._+-]+$/;
const CONTAINER_ID = /^[0-9a-f]{12,64}$/;
const SESSION_FILE = /^[0-9A-Za-z][0-9A-Za-z._-]*\.jsonl$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_RESUME_ARGS = 64;
const MAX_RESUME_BYTES = 8192;

export function resumeArgvRejection(argv, { maxArgs = MAX_RESUME_ARGS, maxBytes = MAX_RESUME_BYTES } = {}) {
  if (!Array.isArray(argv) || argv.length === 0) return "resume_argv must not be empty";
  if (argv.length > maxArgs) return `resume_argv allows at most ${maxArgs} arguments`;
  if (argv.reduce((n, a) => n + String(a).length, 0) > maxBytes) {
    return `resume_argv allows at most ${maxBytes} bytes`;
  }
  if (argv.some((a) => CONTROL_CHARS.test(a))) return "resume_argv must not contain control characters";
  if (argv.some((a) => String(a).includes("'"))) return "resume_argv must not contain apostrophes";
  const first = String(argv[0]);
  if (!/^[A-Za-z0-9_.-]+$/.test(first) || first.startsWith("-")) {
    return "resume_argv must start with a plain command name, not a path";
  }
  return null;
}

export function sessionPrefixHolds(hostSessionsDir, containerSessionDir = CONTAINER_SESSION_DIR) {
  const tail = String(containerSessionDir)
    .replace(/\/+$/, "")
    .split("/")
    .slice(-2)
    .join("/");
  return String(hostSessionsDir).replace(/\/+$/, "").endsWith(tail);
}

export function sessionPaths({ hostSessionsDir, sessionId, containerSessionDir = CONTAINER_SESSION_DIR }) {
  const id = String(sessionId);
  if (!SESSION_FILE.test(id) || id.includes("..")) {
    return { ok: false, reason: `unsafe session file name ${JSON.stringify(id)}` };
  }
  if (!sessionPrefixHolds(hostSessionsDir, containerSessionDir)) {
    return { ok: false, reason: `session prefix rewrite does not hold (${hostSessionsDir})` };
  }
  return {
    ok: true,
    hostPath: `${String(hostSessionsDir).replace(/\/+$/, "")}/${id}`,
    containerPath: `${String(containerSessionDir).replace(/\/+$/, "")}/${id}`,
  };
}

export function buildResumeArgv({ containerId, containerPath, term, colorterm }) {
  const id = String(containerId ?? "");
  if (!CONTAINER_ID.test(id)) {
    return { ok: false, reason: `sandbox container id ${JSON.stringify(id)} is not a docker id (12-64 hex)` };
  }
  const path = String(containerPath ?? "");
  if (!path.startsWith("/") || CONTROL_CHARS.test(path) || path.includes("'")) {
    return { ok: false, reason: `container session path ${JSON.stringify(path)} must be absolute, apostrophe-free, control-char-free` };
  }
  const envFlags = [];
  for (const [name, value] of [
    ["TERM", term],
    ["COLORTERM", colorterm],
  ]) {
    if (value !== undefined && value !== null && value !== "" && !CONTROL_CHARS.test(value) && !String(value).includes("'") && TERMINAL_ENV.test(value)) {
      envFlags.push("-e", `${name}=${value}`);
    }
  }
  const env = envFlags.length ? `${envFlags.join(" ")} ` : "";
  const script =
    `docker start ${id} >/dev/null 2>&1; ` +
    `docker exec -it ${env}${id} pi --session ${path} ` +
    `|| echo "${RESUME_HINT}"`;
  const argv = ["sh", "-c", script];
  const rejection = resumeArgvRejection(argv);
  if (rejection) return { ok: false, reason: rejection };
  return { ok: true, argv, bytes: script.length };
}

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

export function sanitizeReport(raw, { paneId, source, agent, nextSeq, requireState = false }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "params must be an object" };
  }
  const params = { ...raw };
  for (const key of STRIPPED_KEYS) delete params[key];
  params.pane_id = paneId;
  params.source = source;
  params.agent = agent;
  params.seq = nextSeq();
  if ("state" in params) {
    if (!ALLOWED_STATES.has(params.state)) {
      return { ok: false, reason: `bad state ${JSON.stringify(params.state)}` };
    }
  } else if (requireState) {
    return { ok: false, reason: "report frame requires state" };
  }
  return { ok: true, params };
}

export function classifyInspectOutcome(outcome) {
  const { code = null, stderr = "", timedOut = false } = outcome || {};
  if (timedOut) return "error";
  if (code === 0) return "exists";
  if (/No such object/i.test(String(stderr))) return "removed";
  return "error";
}

function inspectContainerOnce(containerId, timeoutMs = CONTAINER_INSPECT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    let stderr = "";
    let timedOut = false;
    let child = null;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      resolve({ code, stderr, timedOut });
    };
    const guard = setTimeout(() => {
      timedOut = true;
      try {
        child?.kill("SIGKILL");
      } catch {
      }
      finish(null);
    }, timeoutMs);
    guard.unref?.();
    try {
      child = spawn("docker", ["inspect", String(containerId)], { stdio: ["ignore", "ignore", "pipe"] });
    } catch {
      finish(null);
      return;
    }
    child.stderr?.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

export function startHerdrBroker(options) {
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
  const inspectProbe = inspectContainer ?? inspectContainerOnce;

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
    const nextSeq = () => {
      lastSeq = Math.max(lastSeq + 1, Date.now());
      return lastSeq;
    };

    const connections = new Set();

    let paused = false;
    let pauseGen = 0;
    let held = null;
    function refuseHeld(h, code, message) {
      log(`REJECTED ${h.req?.method ?? "(no method)"} (${code}) id=${h.req?.id ?? "?"}`);
      if (!h.client || h.client.destroyed) return;
      rejectWith(h.client, h.req?.id, code, message);
    }
    function pause() {
      const h = held;
      held = null;
      if (h) refuseHeld(h, "paused", "broker paused (ladder engage): held report not forwarded");
      if (paused) return;
      paused = true;
      pauseGen++;
      paneHeld = false;
      reportedSession = null;
      log("broker tier PAUSED (ladder engage, spec §5.2/§5.3) — container frames held, restore leg gated off");
    }
    function resume() {
      if (!paused) return;
      paused = false;
      log("broker tier RESUMED (ladder recovery, spec §5.3/§5.4) — held frame forwards now; restore leg re-gates on the next accepted state report");
      const h = held;
      held = null;
      if (h) {
        h.params.seq = nextSeq();
        void forwardAllowed(h.req, h.params, h.client);
      }
    }

    let resumeEnabled = false;
    let sessionTimer = null;
    let paneHeld = false;
    let observedSession = null;
    let reportedSession = null;
    let metaInFlight = false;
    const degradedOnce = new Set();
    if (sessionsDir !== undefined && containerIdPath !== undefined) {
      if (sessionPrefixHolds(sessionsDir, containerSessionDir)) {
        resumeEnabled = true;
      } else {
        log(
          `RESUME DEGRADED: session prefix rewrite does not hold (host dir ${sessionsDir} vs container ${containerSessionDir}) — in-container restore disabled (spec §4.4)`,
        );
      }
    } else {
      log("RESUME OFF: no session/container metadata configured — herdr restores a plain shell");
    }
    const degradeOnce = (tag, line) => {
      if (degradedOnce.has(tag)) return;
      degradedOnce.add(tag);
      log(line);
    };
    const readLatestSessionFile = () => {
      try {
        let newest = null;
        let newestMtime = -1;
        for (const f of readdirSync(sessionsDir)) {
          if (!f.endsWith(".jsonl")) continue;
          const m = statSync(join(sessionsDir, f)).mtimeMs;
          if (m > newestMtime) {
            newestMtime = m;
            newest = f;
          }
        }
        return newest;
      } catch {
        return null;
      }
    };
    const readContainerId = () => {
      try {
        const id = readFileSync(containerIdPath, "utf8").trim();
        return /^[0-9a-f]{12,64}$/.test(id) ? id : null;
      } catch {
        return null;
      }
    };
    async function reportSessionMeta(reason) {
      if (!resumeEnabled || !paneHeld || paused || metaInFlight) return;
      const session = observedSession;
      if (!session || session === reportedSession) return;
      const genAtClaim = pauseGen;
      metaInFlight = true;
      try {
        const containerId = readContainerId();
        if (!containerId) {
          degradeOnce(
            "container-id",
            `RESUME DEGRADED: sandbox id file missing/invalid — session metadata not reported yet (${reason})`,
          );
          return;
        }
        const paths = sessionPaths({ hostSessionsDir: sessionsDir, sessionId: session, containerSessionDir });
        if (!paths.ok) {
          degradeOnce("paths", `RESUME DEGRADED: ${paths.reason} — in-container restore disabled for this session`);
          reportedSession = session;
          return;
        }
        const resume = buildResumeArgv({ containerId, containerPath: paths.containerPath, term, colorterm });
        if (!resume.ok) {
          degradeOnce("argv", `RESUME DEGRADED: ${resume.reason} — in-container restore disabled for this session`);
          reportedSession = session;
          return;
        }
        const seq = nextSeq();
        const resp = await forwardUpstream({
          id: `broker-session:${seq}`,
          method: "pane.report_agent_session",
          params: {
            pane_id: paneId,
            source,
            agent,
            seq,
            agent_session_path: paths.hostPath,
            resume_argv: resume.argv,
          },
        });
        let accepted = false;
        try {
          accepted = !JSON.parse(resp)?.error;
        } catch {
        }
        if (accepted && pauseGen !== genAtClaim) {
          log(
            "RESUME session ack arrived after the engage release — latch dropped, the restore leg re-reports after recovery (§5.2/§5.3)",
          );
        } else if (accepted) {
          reportedSession = session;
          log(`RESUME session reported: session=${session} container=${containerId} seq=${seq} bytes=${resume.bytes} (${reason})`);
        } else {
          log(`RESUME session report DEFERRED (upstream error) seq=${seq} — retries on the session poll`);
        }
      } finally {
        metaInFlight = false;
      }
    }
    let watchdogTimer = null;
    let watchdogCapturedId = null;
    let watchdogConfirmed = false;
    let watchdogStrikes = 0;
    let watchdogProbeInFlight = false;
    let watchdogDone = false;
    async function watchdogTick() {
      if (watchdogDone || watchdogProbeInFlight || watchdogTimer === null) return;
      const filed = readContainerId();
      if (watchdogCapturedId && filed && filed !== watchdogCapturedId) {
        if (!watchdogConfirmed) {
          watchdogCapturedId = filed;
          watchdogStrikes = 0;
        } else {
          watchdogDone = true;
          log(
            `broker STOPPED: sandbox container ${watchdogCapturedId} confirmed replaced — the sandbox id file now names ${filed} (an old container id never comes back)`,
          );
          stop();
          return;
        }
      }
      if (!watchdogCapturedId) {
        if (!filed) return;
        watchdogCapturedId = filed;
        watchdogStrikes = 0;
      }
      watchdogProbeInFlight = true;
      let outcome;
      try {
        outcome = await inspectProbe(watchdogCapturedId);
      } catch {
        outcome = { code: null, stderr: "", timedOut: false };
      }
      watchdogProbeInFlight = false;
      if (watchdogTimer === null) return;
      const verdict = classifyInspectOutcome(outcome);
      if (verdict === "exists") {
        watchdogConfirmed = true;
        watchdogStrikes = 0;
        return;
      }
      if (verdict === "removed") {
        watchdogStrikes += 1;
        if (watchdogStrikes >= 2) {
          watchdogDone = true;
          log(
            `broker STOPPED: sandbox container ${watchdogCapturedId} confirmed removed — docker inspect returned No such object twice consecutively (one interval apart)`,
          );
          stop();
        }
        return;
      }
      watchdogStrikes = 0;
    }
    if (resumeEnabled) {
      sessionTimer = setInterval(() => {
        try {
          const newest = readLatestSessionFile();
          if (newest && newest !== observedSession) {
            observedSession = newest;
            log(`RESUME session observed: ${newest} (host ${sessionsDir})`);
          }
          void reportSessionMeta("session-poll");
        } catch {
        }
      }, sessionPollMs);
      sessionTimer.unref?.();
    }

    function rejectWith(client, reqId, code, message) {
      client.write(errorFrameLine(reqId, code, message));
    }

    function rejectAndClose(client, reqId, code, message) {
      rejectWith(client, reqId, code, message);
      const t = setTimeout(() => {
        try {
          client.destroy();
        } catch {
        }
      }, 250);
      t.unref?.();
      client.once("close", () => clearTimeout(t));
    }

    function handleHello(line, client) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        log(`REJECTED unparseable hello — closing`);
        client.destroy();
        return false;
      }
      if (req?.method !== HELLO_METHOD || !constantTimeEqual(req?.params?.token, token)) {
        log(`REJECTED connection (bad token) id=${req?.id ?? "?"}`);
        rejectWith(client, req?.id, "unauthorized");
        client.end();
        return false;
      }
      log(`connection authenticated id=${req.id}`);
      client.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
      return true;
    }

    function forwardUpstream(frame) {
      return new Promise((resolveFrame) => {
        log(`-> ${frame.method} state=${frame.params?.state ?? "-"} seq=${frame.params?.seq ?? "-"} pane=${paneId}`);
        let done = false;
        const finish = (line) => {
          if (done) return;
          done = true;
          clearTimeout(guard);
          try {
            up.destroy();
          } catch {
          }
          resolveFrame(line);
        };
        const guard = setTimeout(
          () => finish(errorFrameLine(frame?.id, "upstream_timeout", `no reply within ${upstreamTimeoutMs}ms`)),
          upstreamTimeoutMs,
        );
        guard.unref?.();
        const up = net.createConnection(socketPath);
        up.write(`${JSON.stringify(frame)}\n`);
        up.on("error", (e) => {
          log(`upstream dial FAILED (${e.code || e.message}) — relaying error frame`);
          onUpstreamFailure?.(String(e.code || e.message));
          finish(errorFrameLine(frame?.id, "upstream_failed", String(e.code || e.message)));
        });
        let buf = "";
        up.on("data", (d) => {
          buf += d.toString();
          const nl = buf.indexOf("\n");
          if (nl < 0) return;
          finish(buf.slice(0, nl + 1));
        });
        up.on("end", () => finish(errorFrameLine(frame?.id, "upstream_failed", "upstream closed without a reply")));
      });
    }

    async function forwardAllowed(req, params, client) {
      const resp = await forwardUpstream({ ...req, params });
      if (!client.destroyed) client.write(resp);
      if (req.method === "pane.report_agent" && !paneHeld) {
        let accepted = false;
        try {
          accepted = !JSON.parse(resp)?.error;
        } catch {
        }
        if (accepted) {
          paneHeld = true;
          void reportSessionMeta("state-report-forwarded");
        } else {
          log(`state report NOT accepted upstream (seq=${params.seq}) — resume reporting stays gated`);
        }
      }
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
      if (paused) {
        const displaced = held;
        held = { req, params: result.params, client };
        log(`HELD ${method} state=${result.params.state ?? "-"} (broker paused — the fallback tier owns the row, spec §5.3)`);
        if (displaced) refuseHeld(displaced, "superseded", "held report displaced by a newer report (latest-wins)");
        return;
      }
      await forwardAllowed(req, result.params, client);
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
      });
      let buf = "";
      let frames = 0;
      let authed = false;
      let refused = false;
      client.on("data", (chunk) => {
        if (refused) return;
        if (buf.length + chunk.length > maxBufferBytes) {
          refused = true;
          log(`REJECTED connection: inbound buffer cap (${maxBufferBytes} bytes) — closing`);
          rejectAndClose(client, "cap", "inbound_overflow", `inbound buffer exceeds ${maxBufferBytes} bytes`);
          return;
        }
        buf += chunk.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          if (!authed) {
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
    server.unref();
    let resolved = false;
    let listening = false;
    let boundPort = 0;
    server.on("listening", () => {
      listening = true;
      const addr = server.address();
      if (addr && typeof addr === "object") boundPort = addr.port;
      if (!resolved) {
        resolved = true;
        log(`listening on 127.0.0.1:${boundPort} (pane ${paneId}, upstream ${socketPath})`);
        if (containerRemovalPollMs > 0 && containerIdPath !== undefined) {
          watchdogTimer = setInterval(() => {
            void watchdogTick();
          }, containerRemovalPollMs);
          watchdogTimer.unref?.();
        }
        resolve({
          port: boundPort,
          addr: `${dialHost}:${boundPort}`,
          token,
          pause,
          resume,
          isListening: () => listening,
          rebind,
          stop,
        });
      } else {
        log(`broker listener REBOUND on 127.0.0.1:${boundPort} — the fork's baked addr:port is restored (spec §5.4)`);
      }
    });
    server.on("error", (e) => {
      if (!resolved) {
        log(
          `FAIL CLOSED: bind 127.0.0.1 failed: ${e.code || e.message} — broker not started; scrape tier runs from t0 (spec §3.2)`,
        );
        resolve(undefined);
        return;
      }
      listening = false;
      log(`broker listener ERROR (${e.code || e.message}) — marked down; the ladder rebinds the same addr:port (spec §5.4)`);
      try {
        server.close();
      } catch {
      }
    });
    function rebind() {
      if (watchdogDone) return Promise.resolve(false);
      if (listening) return Promise.resolve(true);
      return new Promise((res) => {
        const ok = () => {
          cleanup();
          res(true);
        };
        const fail = () => {
          cleanup();
          res(false);
        };
        const cleanup = () => {
          server.removeListener("listening", ok);
          server.removeListener("error", fail);
        };
        server.once("listening", ok);
        server.once("error", fail);
        try {
          server.listen(boundPort, "127.0.0.1");
        } catch {
          cleanup();
          res(false);
        }
      });
    }
    function stop() {
      if (sessionTimer) {
        clearInterval(sessionTimer);
        sessionTimer = null;
      }
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      listening = false;
      try {
        server.close();
      } catch {
      }
      for (const client of connections) {
        try {
          client.destroy();
        } catch {
        }
      }
    }
    server.listen(0, "127.0.0.1");
  });
}
