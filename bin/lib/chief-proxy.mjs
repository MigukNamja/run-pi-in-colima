
import net from "node:net";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";


export const HELLO_METHOD = "broker.hello";
export const REPORT_METHODS = new Set([
  "pane.report_agent",
  "pane.report_agent_session",
  "pane.report_metadata",
  "pane.release_agent",
]);
export const FEED_METHOD = "chief.feed";
export const CHIEF_SOURCE = "custom:chief-v1";
export const CREW_PANE_RE = /^chief-crew-[A-Za-z0-9._-]{1,64}$/;
export const DEFAULT_MAX_CONNECTIONS = 16;
export const DEFAULT_MAX_FRAMES_PER_CONNECTION = 128;
export const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;
export const AUDIT_SEGMENT_LINES = 1000;
export const FEED_TAIL_LINES = 40;
export const FEED_TAIL_BYTES = 8 * 1024;
export const FEED_WINDOW_MS = 24 * 60 * 60 * 1000;
export const FEED_CAP_BYTES = 256 * 1024;
export const CENSUS_SLA_MS = 3000;
export const UPSTREAM_TIMEOUT_MS = 5000;


export function constantTimeEqual(a, b) {
  const da = crypto.createHash("sha256").update(String(a ?? "")).digest();
  const db = crypto.createHash("sha256").update(String(b ?? "")).digest();
  return crypto.timingSafeEqual(da, db);
}

export function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

export function errorFrameLine(id, code, message) {
  return `${JSON.stringify({ id: id ?? "?", error: { code, ...(message ? { message } : {}) } })}\n`;
}


function lastLines(text, maxLines, maxBytes) {
  let lines = text.length ? text.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (lines.length > maxLines) lines = lines.slice(lines.length - maxLines);
  let chunk = lines.slice();
  const bytesOf = (arr) => Buffer.byteLength(arr.join("\n"), "utf8");
  if (bytesOf(chunk) > maxBytes) {
    while (chunk.length > 1 && bytesOf(chunk) > maxBytes) chunk = chunk.slice(1);
    if (bytesOf(chunk) > maxBytes) return "";
    return chunk.join("\n");
  }
  return chunk.join("\n");
}

export function buildUniverseFeed({ sessionsDir, census, now = Date.now() } = {}) {
  const out = { ok: true, census: { ok: false, output: "", error: "not-run" }, sessions: [], feedTruncated: false };
  if (census !== undefined) {
    out.census = census;
  }
  if (!sessionsDir) {
    out.ok = false;
    out.reason = "no sessions dir configured";
    return out;
  }
  let files;
  try {
    files = readdirSync(sessionsDir);
  } catch {
    out.ok = false;
    out.reason = "sessions dir unreadable";
    return out;
  }
  let total = 0;
  const entries = [];
  for (const f of files) {
    if (!f.endsWith(".jsonl")) continue;
    let st;
    try {
      st = statSync(join(sessionsDir, f));
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (now - st.mtimeMs > FEED_WINDOW_MS) continue;
    entries.push({ f, mtimeMs: st.mtimeMs, size: st.size });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { f, mtimeMs } of entries) {
    let text = "";
    try {
      text = readFileSync(join(sessionsDir, f), "utf8");
    } catch {
      continue;
    }
    const tail = lastLines(text, FEED_TAIL_LINES, FEED_TAIL_BYTES);
    const cost = Buffer.byteLength(tail, "utf8");
    if (total + cost > FEED_CAP_BYTES) {
      out.feedTruncated = true;
      break;
    }
    out.sessions.push({
      id: f.replace(/\.jsonl$/, ""),
      mtime: new Date(mtimeMs).toISOString(),
      tail,
      truncated: tail.length < text.length,
    });
    total += cost;
  }
  return out;
}

export function defaultCensus(command = process.env.CHIEF_CENSUS_CMD || "") {
  const argv = command
    ? ["sh", "-c", command]
    : ["herdr", "agent", "list"];
  return () =>
    new Promise((resolve) => {
      execFile(argv[0], argv.slice(1), { timeout: CENSUS_SLA_MS, encoding: "utf8" }, (err, stdout) => {
        if (err) resolve({ ok: false, output: String(stdout ?? ""), error: String(err?.code || err?.message || err) });
        else resolve({ ok: true, output: String(stdout ?? ""), error: "" });
      });
    });
}


export function chiefAuditAppend(auditPath, { actor, action_class, target, decision, origin }) {
  mkdirSync(dirname(auditPath), { recursive: true });
  const last = chiefAuditLast(auditPath);
  let seq = 1;
  let lines = 0;
  if (last) {
    seq = last.seq + 1;
    lines = chiefAuditCount(auditPath);
  }
  if (lines >= AUDIT_SEGMENT_LINES) {
    renameSync(auditPath, `${auditPath}.1`);
    seq = 1;
  }
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    seq,
    actor: String(actor ?? "unknown"),
    action_class: String(action_class ?? "unknown"),
    target: String(target ?? "-"),
    decision: decision === "ALLOW" ? "ALLOW" : "DENY",
    origin: String(origin ?? "spawned-crew"),
  });
  appendFileSync(auditPath, `${line}\n`);
  return line;
}

export function chiefAuditLast(auditPath) {
  let buf = "";
  try {
    buf = readFileSync(auditPath, "utf8");
  } catch {
    return null;
  }
  const lines = buf.split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]);
      if (typeof o.seq === "number") return o;
    } catch {
    }
  }
  return null;
}

function chiefAuditCount(auditPath) {
  try {
    return readFileSync(auditPath, "utf8").split("\n").filter((l) => l.trim()).length;
  } catch {
    return 0;
  }
}

export function chiefAuditVerify(auditPath, lookback = 20, now = Date.now()) {
  let buf = "";
  try {
    buf = readFileSync(auditPath, "utf8");
  } catch {
    return { ok: false, reason: "audit log missing" };
  }
  const lines = buf.split("\n").filter((l) => l.trim());
  if (!lines.length) return { ok: false, reason: "audit log empty" };
  const slice = lines.slice(Math.max(0, lines.length - lookback));
  let prev = null;
  let lastTs = null;
  for (const l of slice) {
    let o;
    try {
      o = JSON.parse(l);
    } catch {
      return { ok: false, reason: "unparseable audit line" };
    }
    if (typeof o.seq !== "number" || typeof o.ts !== "string" || !o.decision) {
      return { ok: false, reason: "audit line missing shape" };
    }
    if (prev !== null && o.seq !== prev + 1) return { ok: false, reason: "seq discontinuity" };
    prev = o.seq;
    lastTs = o.ts;
  }
  const t = Date.parse(lastTs);
  if (!Number.isFinite(t)) return { ok: false, reason: "unparseable last timestamp" };
  if (now - t > FEED_WINDOW_MS) return { ok: false, reason: "audit log stale" };
  return { ok: true, reason: "" };
}


export function startChiefProxy({
  socketPath,
  auditPath,
  token = generateToken(),
  dialHost = "192.168.5.2",
  bindHost = "127.0.0.1",
  source = CHIEF_SOURCE,
  sessionsDir,
  census,
  maxConnections = DEFAULT_MAX_CONNECTIONS,
  maxFramesPerConnection = DEFAULT_MAX_FRAMES_PER_CONNECTION,
  maxBufferBytes = DEFAULT_MAX_BUFFER_BYTES,
  upstreamTimeoutMs = UPSTREAM_TIMEOUT_MS,
  log = () => {},
} = {}) {
  const censusFn = census || defaultCensus();
  return new Promise((resolve) => {
    if (!socketPath || !auditPath) {
      log("FAIL CLOSED: need CHIEF_SOCKET_PATH and CHIEF_AUDIT_PATH — proxy not started");
      resolve(undefined);
      return;
    }
    let lastSeq = 0;
    const nextSeq = () => {
      lastSeq = Math.max(lastSeq + 1, Date.now());
      return lastSeq;
    };

    let audit = (entry) => chiefAuditAppend(auditPath, entry);

    const connections = new Set();

    function forwardUpstream(frame) {
      return new Promise((resolveFrame) => {
        let done = false;
        const finish = (line, errKind = "") => {
          if (done) return;
          done = true;
          clearTimeout(guard);
          try {
            up.destroy();
          } catch {
          }
          if (errKind) resolveFrame({ line, error: errKind });
          else resolveFrame({ line, error: null });
        };
        const guard = setTimeout(
          () => finish(errorFrameLine(frame?.id, "upstream_timeout", `no reply within ${upstreamTimeoutMs}ms`), "upstream_timeout"),
          upstreamTimeoutMs,
        );
        guard.unref?.();
        const up = net.createConnection(socketPath);
        up.write(`${JSON.stringify(frame)}\n`);
        up.on("error", (e) => {
          log(`upstream dial FAILED (${e.code || e.message}) — relaying error frame`);
          finish(errorFrameLine(frame?.id, "upstream_failed", String(e.code || e.message)), "upstream_failed");
        });
        let buf = "";
        up.on("data", (d) => {
          buf += d.toString();
          const nl = buf.indexOf("\n");
          if (nl < 0) return;
          finish(buf.slice(0, nl + 1));
        });
        up.on("end", () => finish(errorFrameLine(frame?.id, "upstream_failed", "upstream closed without a reply"), "upstream_failed"));
      });
    }

    function rejectWith(client, reqId, code, message) {
      if (client.destroyed) return;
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

    async function serveFeed(reqId, client) {
      const universe = buildUniverseFeed({ sessionsDir, census: await censusFn() });
      audit({
        actor: "firstmate",
        action_class: "universe-feed:pull",
        target: `census:${universe.census.ok ? "ok" : "degraded"}+tails:${universe.sessions.length}`,
        decision: "ALLOW",
        origin: "observation",
      });
      if (client.destroyed) return;
      client.write(`${JSON.stringify({ id: reqId ?? "?", result: { universe } })}\n`);
    }

    function handleHello(line, client) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        log("REJECTED unparseable hello — closing");
        audit({ actor: "unauthenticated", action_class: "frame:unparseable", target: "hello", decision: "DENY", origin: "spawned-crew" });
        client.destroy();
        return false;
      }
      if (req?.method !== HELLO_METHOD || !constantTimeEqual(req?.params?.token, token)) {
        log(`REJECTED connection (bad token) id=${req?.id ?? "?"}`);
        audit({ actor: "unauthenticated", action_class: "auth:hello", target: "chief-proxy", decision: "DENY", origin: "spawned-crew" });
        rejectAndClose(client, req?.id, "unauthorized");
        return false;
      }
      log(`connection authenticated id=${req.id}`);
      audit({ actor: "firstmate", action_class: "auth:hello", target: "chief-proxy", decision: "ALLOW", origin: "spawned-crew" });
      client.write(`${JSON.stringify({ id: req.id, result: { ok: true } })}\n`);
      return true;
    }

    async function handleRequest(line, client, frames) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        log(`REJECTED unparseable frame ${frames} — closing`);
        audit({ actor: "firstmate", action_class: "frame:unparseable", target: "data", decision: "DENY", origin: "spawned-crew" });
        client.destroy();
        return;
      }
      const method = req?.method;
      if (method === FEED_METHOD) {
        await serveFeed(req?.id, client);
        return;
      }
      if (!REPORT_METHODS.has(method)) {
        log(`REJECTED ${method ?? "(no method)"} (disallowed) id=${req?.id ?? "?"}`);
        audit({ actor: String(req?.params?.agent ?? "firstmate"), action_class: `refused:${method ?? "(no method)"}`, target: String(req?.params?.pane_id ?? "-"), decision: "DENY", origin: "spawned-crew" });
        rejectWith(client, req?.id, "method_not_allowed");
        return;
      }
      const paneId = req?.params?.pane_id;
      if (!CREW_PANE_RE.test(String(paneId ?? ""))) {
        log(`REJECTED ${method} (pane outside the chief-crew namespace) id=${req?.id ?? "?"}`);
        audit({ actor: String(req?.params?.agent ?? "firstmate"), action_class: `refused:${method}`, target: String(paneId ?? "-"), decision: "DENY", origin: "spawned-crew" });
        rejectWith(client, req?.id, "invalid", "pane outside the chief-crew namespace");
        return;
      }
      const params = { ...(req.params ?? {}), source, seq: nextSeq() };
      log(`-> ${method} seq=${params.seq} pane=${paneId}`);
      audit({ actor: String(params.agent ?? "firstmate"), action_class: `report-class:${method}`, target: String(paneId), decision: "ALLOW", origin: "spawned-crew" });
      const resp = await forwardUpstream({ ...req, params });
      if (resp?.line && !client.destroyed) client.write(resp.line);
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
          audit({ actor: "unauthenticated", action_class: "frame:inbound_overflow", target: "connection", decision: "DENY", origin: "spawned-crew" });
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
            audit({ actor: "firstmate", action_class: "frame:cap", target: "connection", decision: "DENY", origin: "spawned-crew" });
            rejectWith(client, "cap", "cap_exceeded");
            client.destroy();
            return;
          }
          void handleRequest(line, client, frames);
        }
      });
    }

    const server = net.createServer(onConnection);
    let resolved = false;
    server.on("listening", () => {
      const addr = server.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      const boundHost = addr && typeof addr === "object" ? addr.address : String(addr ?? bindHost);
      log(`listening on ${boundHost}:${port} (upstream ${socketPath}, feed dir ${sessionsDir ?? "-"})`);
      try {
        audit({
          actor: "chief-proxy",
          action_class: "lifecycle.proxy-start",
          target: `${boundHost}:${port}`,
          decision: "ALLOW",
          origin: "self",
        });
      } catch (e) {
        log(`FAIL CLOSED: audit write failed (${e?.code || e?.message}) — proxy not started`);
        try {
          server.close();
        } catch {
        }
        if (!resolved) {
          resolved = true;
          resolve(undefined);
        }
        return;
      }
      if (!resolved) {
        resolved = true;
        resolve({
          port,
          addr: `${dialHost}:${port}`,
          token,
          stop,
          audit,
        });
      }
    });
    server.on("error", (e) => {
      try {
        audit({
          actor: "chief-proxy",
          action_class: "lifecycle.proxy-error",
          target: String(e?.code || e?.message || "error"),
          decision: "DENY",
          origin: "self",
        });
      } catch {
      }
      try {
        server.close();
      } catch {
      }
      if (!resolved) {
        log(`FAIL CLOSED: bind ${bindHost} failed: ${e.code || e.message} — proxy not started`);
        resolved = true;
        resolve(undefined);
      }
    });
    function stop() {
      try {
        audit({ actor: "chief-proxy", action_class: "lifecycle.proxy-stop", target: "chief-proxy", decision: "ALLOW", origin: "self" });
      } catch {
      }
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
    server.listen(0, bindHost);
  });
}

export function chiefProbe({ port, token, slaMs = 3000, host = "127.0.0.1" }) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok, error) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      try {
        client.destroy();
      } catch {
      }
      resolve({ ok, ms: Date.now() - t0, error });
    };
    const guard = setTimeout(() => finish(false, "sla_exceeded"), slaMs);
    const client = net.createConnection({ host, port }, () => {
      client.write(`${JSON.stringify({ id: "probe", method: HELLO_METHOD, params: { token } })}\n`);
    });
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          finish(false, "unparseable reply");
          return;
        }
        if (msg?.error) {
          finish(false, String(msg.error.code || msg.error.message || "error"));
          return;
        }
        if (msg?.result?.ok === true) {
          client.write(`${JSON.stringify({ id: "probe-feed", method: FEED_METHOD, params: {} })}\n`);
          continue;
        }
        if (msg?.result?.universe) {
          finish(Boolean(msg.result.universe?.census?.ok), msg.result.universe?.census?.ok ? "" : "census_not_ok");
          return;
        }
      }
    });
    client.on("error", (e) => finish(false, String(e?.code || e?.message || e)));
    client.on("close", () => finish(false, "closed"));
  });
}


function isMain() {
  try {
    return process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
  } catch {
    return false;
  }
}

const CLI_ENV_SHA256HEX = /^[0-9a-f]{64}$/;

async function chiefProxyMain() {
  const env = process.env;
  const log = (m) => console.log(m);
  const auditPath = env.CHIEF_AUDIT_PATH || "";
  if (!auditPath || !CLI_ENV_SHA256HEX.test(env.CHIEF_TOKEN || "")) {
    console.log(`FAIL CLOSED: chief proxy needs CHIEF_AUDIT_PATH and a 256-bit CHIEF_TOKEN (${env.CHIEF_TOKEN ? "bad shape" : "missing"})`);
    process.exit(1);
  }
  const proxy = await startChiefProxy({
    socketPath: env.CHIEF_SOCKET_PATH || "",
    auditPath,
    token: env.CHIEF_TOKEN,
    dialHost: env.CHIEF_DIAL_HOST || "192.168.5.2",
    bindHost: env.CHIEF_BIND_HOST || "127.0.0.1",
    source: env.CHIEF_SOURCE || CHIEF_SOURCE,
    sessionsDir: env.CHIEF_SESSIONS_DIR || "",
    log,
  });
  if (!proxy) {
    console.log("FAIL CLOSED: chief proxy did not start (see the line above)");
    process.exit(1);
  }
  const stopAndExit = (sig) => {
    proxy.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => stopAndExit("SIGTERM"));
  process.on("SIGINT", () => stopAndExit("SIGINT"));
}

if (isMain()) await chiefProxyMain();
