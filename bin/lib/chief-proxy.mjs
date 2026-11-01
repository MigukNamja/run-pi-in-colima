// chief-proxy.mjs — the chief proxy (chief-bridge spec §3–§7, build ticket
// #254). The host-local intermediary that fronts herdr for the Chief
// container: it authenticates firstmate with a chief-scoped token (Plan B —
// the proxy SYNTHESIZES the Appendix-A-shaped report-only credential itself,
// ratified 2026-11-01 on the Chief-v1 ticket: installed herdr is 0.9.5,
// per-pane report tokens unshipped), and forwards report-class calls only —
// its method allowlist structurally excludes command-class methods
// (send_text, agent.start, server.stop), which are refused AND audited.
// The container never holds raw herdr.sock (secure-herdr-channel spec §5
// never-list: no raw socket, no socat passthrough, no 0.0.0.0/LAN binds, no
// persistent secrets); the bind is ALWAYS 127.0.0.1 on an ephemeral port —
// the container dials colima's pinned user-v2 gateway and Lima's gvproxy
// NATs it to host loopback (the tui broker's proven mechanic, research API
// §3), so 127.0.0.1 + NAT stays strictly narrower than any LAN bind.
//
// The v1 scope sentence (owner-confirmed, chief-bridge spec §1): the Chief
// commands its own crew and observes every other pi agent — the proxy makes
// both halves structural. Crew panes report through the proxy under a
// RESERVED NAMESPACE (pane_id must match /^chief-crew-/); a frame naming a
// pane outside the namespace is refused and audited, so a compromised crew
// pane can neither forge a foreign agent's herdr row nor reach a command
// method. Observation is served, not routed: the chief.feed method (this
// proxy's own, never forwarded upstream) assembles the universe document —
// the herdr pane census via the host's read-only herdr CLI plus
// `.sandcastle/pi-sessions/` transcript tails under the §7 caps (last 40
// lines or 8 KiB per transcript, 24 h window, 256 KiB total per pull).
// firstmate PULLS the feed (the repo never pushes into its context); the
// pi-sessions mount stays read-only for firstmate's direct reads.
//
// Identity re-issue at forward time (Appendix A ask 3's relay contract):
// every forwarded frame carries the proxy's own source identity
// (custom:chief-v1) and a forward-time seq on a monotonic Date.now() stream
// (ground-truth rule 3 — herdr silently drops equal/small seqs); pane_id and
// the crew agent label ride through unchanged. One fresh upstream connection
// per forwarded frame — the herdr-broker's proven shape (frame written at
// connection-object creation; Node buffers pre-connect writes in order).
//
// Audit (spec §6, D3: "the log is the only evidence"): the file
// .sandcastle/logs/chief-audit.log gets one ISO-timestamped JSONL line per
// action — {ts, seq, actor, action_class, target, decision, origin} with
// decision ALLOW|DENY and origin spawned-crew|observation|self — including
// every proxy refusal and every feed pull, at exactly this one choke point
// (all audit writes flow through auditAppend). Retention is
// size-capped keep-last-N rotation: at 1000 lines the current segment is
// renamed .1 (previous segment kept) and a fresh one starts; the per-line
// seq restarts at 1 per segment (§6's tamper-evidence class, v1: detection,
// not prevention — line-sequence continuity is checked on read by
// chief.sh status; host root can always rewrite the file, the accepted
// herdr-broker.log class). Hash-chaining is the named upgrade, not v1.
//
// Lifecycle wiring is chief.sh's: it mints the 256-bit token per
// `chief.sh start` (node:crypto randomBytes — never persisted), runs this
// module as a host subprocess for the chief start…stop span, and re-keys on
// restart. The token is handed to the container via HERDR_* env only; the
// proxy holds it in memory alone.

import net from "node:net";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

// ─── Constants (spec-pinned; exported for the offline suites) ──────────────

export const HELLO_METHOD = "broker.hello";
// The report-class call surface (GLOSSARY: secure-herdr-channel spec
// Appendix A ask 2) — the ONLY method class forwarded upstream. Everything
// else is command-class or foreign and is refused + audited (§3).
export const REPORT_METHODS = new Set([
  "pane.report_agent",
  "pane.report_agent_session",
  "pane.report_metadata",
  "pane.release_agent",
]);
export const FEED_METHOD = "chief.feed";
export const CHIEF_SOURCE = "custom:chief-v1";
// The reserved crew namespace: forwarded report frames may only name panes
// the Chief owns by construction (its crew's reported rows). A foreign
// pane_id can never cross the proxy — no forged rows in herdr's census.
export const CREW_PANE_RE = /^chief-crew-[A-Za-z0-9._-]{1,64}$/;
export const DEFAULT_MAX_CONNECTIONS = 16;
export const DEFAULT_MAX_FRAMES_PER_CONNECTION = 128;
export const AUDIT_SEGMENT_LINES = 1000; // §6: 1000 lines per segment, previous segment kept
export const FEED_TAIL_LINES = 40; // §7: last 40 lines or 8 KiB per transcript, whichever smaller
export const FEED_TAIL_BYTES = 8 * 1024;
export const FEED_WINDOW_MS = 24 * 60 * 60 * 1000; // §7: only transcripts modified within the last 24 h
export const FEED_CAP_BYTES = 256 * 1024; // §7: 256 KiB total cap per pull
export const CENSUS_SLA_MS = 3000; // the census read's own exec timeout (status SLA lives in chief.sh)

// ─── Small shared helpers ───────────────────────────────────────────────────

// Constant-time equality over sha256 digests: both inputs are hashed first,
// so length leaks nothing (the herdr-broker's proven shape).
export function constantTimeEqual(a, b) {
  const da = crypto.createHash("sha256").update(String(a ?? "")).digest();
  const db = crypto.createHash("sha256").update(String(b ?? "")).digest();
  return crypto.timingSafeEqual(da, db);
}

export function generateToken() {
  // 256 bits, hex — the spec's node:crypto randomBytes posture (§3 Plan B).
  return crypto.randomBytes(32).toString("hex");
}

// ─── The universe feed (spec §7 — pure, exported for test/chiefproxy.test.mjs)

function lastLines(text, maxLines, maxBytes) {
  // Last maxLines whole lines of text, then byte-capped to the last maxBytes
  // whole lines ("last 40 lines or 8 KiB, whichever smaller") — no partial
  // line ever surfaces.
  let lines = text.length ? text.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (lines.length > maxLines) lines = lines.slice(lines.length - maxLines);
  let chunk = lines.slice();
  const bytesOf = (arr) => Buffer.byteLength(arr.join("\n"), "utf8");
  if (bytesOf(chunk) > maxBytes) {
    while (chunk.length > 1 && bytesOf(chunk) > maxBytes) chunk = chunk.slice(1);
    if (bytesOf(chunk) > maxBytes) return ""; // a single line over the cap surfaces nothing
    return chunk.join("\n");
  }
  return chunk.join("\n");
}

// buildUniverseFeed OPTS — assembles the §7 composite document:
//   { ok, census, sessions: [{id, mtime, tail, truncated}], feedTruncated, reason }
// Sessions: only *.jsonl transcripts modified within FEED_WINDOW_MS of
// `now`, newest first; tail per the 40-lines/8-KiB cap; whole pull capped at
// FEED_CAP_BYTES (feedTruncated=true when the cap stopped inclusion). Read
// scope: sessionsDir only, plus the census callback — nothing more (the
// container's paths stay outside by construction; here the same rule is
// enforced by taking ONLY these two inputs).
export function buildUniverseFeed({ sessionsDir, census, now = Date.now() } = {}) {
  const out = { ok: true, census: { ok: false, output: "", error: "not-run" }, sessions: [], feedTruncated: false };
  if (census !== undefined) {
    out.census = census; // precomputed census result ({ok, output, error}) — the caller awaited the census read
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
    out.ok = false; // dir not created yet — the feed degrades, it never throws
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
    if (now - st.mtimeMs > FEED_WINDOW_MS) continue; // the 24 h read window
    entries.push({ f, mtimeMs: st.mtimeMs, size: st.size });
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs); // newest first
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
      out.feedTruncated = true; // §7: 256 KiB cap per pull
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

// Census default: the host's read-only herdr CLI (the census authority). The
// proxy never needs a command-class surface for this — `agent list` only.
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

// ─── The audit log (spec §6 — the one writer; every line flows through here)

// chiefAuditAppend AUDITPATH ENTRY — one JSONL line: {ts, seq, actor,
// action_class, target, decision, origin}. Keeps the seq continuous by
// reading the segment's last seq (entries may arrive out of band from
// chief.sh lifecycle lines). Rotates at AUDIT_SEGMENT_LINES
// (current → .1, keep-previous), resetting the seq per segment.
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
    renameSync(auditPath, `${auditPath}.1`); // keep exactly the previous segment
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

//chiefAuditLast AUDITPATH — the last parseable audit line ({null} when the
// segment is empty/absent); chief.sh shares this shape for its own appends,
// so the seq stays continuous across both writers within a segment.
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
      /* skip trailing partial/wrong lines */
    }
  }
  return null;
}

function chiefAuditCount(auditPath) {
  // Cheap-enough line count for the rotation gate (segments are ≤1000+ε lines).
  try {
    return readFileSync(auditPath, "utf8").split("\n").filter((l) => l.trim()).length;
  } catch {
    return 0;
  }
}

// chiefAuditVerify AUDITPATH LOOKBACK — the §6 on-read checks: every line
// parses, seq continuity holds (each seq is exactly previous+1 within the
// segment), and the last line is not stale (ts within 24 h — an idle chief
// is healthy; a crashed or tampered writer is not). Returns {ok, reason}.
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

// ─── The proxy server ──────────────────────────────────────────────────────

// startChiefProxy OPTIONS — resolves { port, addr, token, stop, audit } or
// undefined (fail closed):
//   socketPath   upstream herdr.sock (host-side); missing → fail closed
//   auditPath    chief-audit.log; missing → fail closed (D3: no audit, no proxy)
//   token        the chief-scoped credential; absent → generated (chief.sh
//                always mints its own); held in memory only
//   dialHost     what the container dials (colima's 192.168.5.2 → gvproxy NAT);
//   sessionsDir  .sandcastle/pi-sessions for chief.feed tails;
//   census       async () => {ok, output} — the census read (default: herdr CLI)
//   maxConnections / maxFramesPerConnection — the broker's caps, same defaults.
// The bind is ALWAYS 127.0.0.1 on an ephemeral port; a bind failure resolves
// undefined — never widened.
export function startChiefProxy({
  socketPath,
  auditPath,
  token = generateToken(),
  dialHost = "192.168.5.2",
  source = CHIEF_SOURCE,
  sessionsDir,
  census,
  maxConnections = DEFAULT_MAX_CONNECTIONS,
  maxFramesPerConnection = DEFAULT_MAX_FRAMES_PER_CONNECTION,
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

    // §10: the chosen port is recorded in the audit log at startup (origin
    // self) — auditAppend with the proper actor/home only chief.sh provides…
    // the proxy records its OWN startup line here (the port exists before
    // chief.sh learns it).
    let audit = (entry) => chiefAuditAppend(auditPath, entry);

    const connections = new Set();

    // One fresh upstream connection per forwarded frame — the broker's proven
    // shape: frame written at object creation (Node buffers pre-connect
    // writes, flushed in order), first response line relayed verbatim, 5 s
    // guard collapses dead upstreams into a synthesized error frame.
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
            /* already gone */
          }
          if (errKind) resolveFrame({ line, error: errKind });
          else resolveFrame({ line, error: null });
        };
        const guard = setTimeout(() => finish("", "upstream_timeout"), 5000);
        guard.unref?.();
        const up = net.createConnection(socketPath);
        up.write(`${JSON.stringify(frame)}\n`);
        up.on("error", (e) => {
          log(`upstream dial FAILED (${e.code || e.message}) — relaying error frame`);
          finish(
            `${JSON.stringify({ id: frame?.id ?? "?", error: { code: "upstream_failed", message: String(e.code || e.message) } })}\n`,
            "upstream_failed",
          );
        });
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

    function rejectWith(client, reqId, code, message) {
      if (client.destroyed) return;
      client.write(`${JSON.stringify({ id: reqId ?? "?", error: { code, ...(message ? { message } : {}) } })}\n`);
    }

    // Auth-class rejection: name the reason, flush the frame (destroy-only can
    // discard a pending write as RST — #115), then tear the socket down after
    // a grace beat. A rejected client must never hold a proxy socket open.
    function rejectAndClose(client, reqId, code, message) {
      rejectWith(client, reqId, code, message);
      const t = setTimeout(() => {
        try {
          client.destroy();
        } catch {
          /* already gone */
        }
      }, 250);
      t.unref?.();
      client.once("close", () => clearTimeout(t));
    }

    // chief.feed — the proxy-served universe document (spec §7). Never
    // forwarded upstream; the census rides the host's read-only CLI under
    // this process's own identity; the audit line is the feed-pull record
    // §6 demands ("including … every feed pull") — ALLOW lines with origin
    // observation, target naming the surfaces and the tail count.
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
        // Command-class or unknown: refused AND audited — the structural bar
        // (§3): the proxy never relays anything a pane could drive.
        log(`REJECTED ${method ?? "(no method)"} (disallowed) id=${req?.id ?? "?"}`);
        audit({ actor: String(req?.params?.agent ?? "firstmate"), action_class: `refused:${method ?? "(no method)"}`, target: String(req?.params?.pane_id ?? "-"), decision: "DENY", origin: "spawned-crew" });
        rejectWith(client, req?.id, "method_not_allowed");
        return;
      }
      const paneId = req?.params?.pane_id;
      if (!CREW_PANE_RE.test(String(paneId ?? ""))) {
        // Identity re-issue bounds: the frame may only name a chief-crew pane.
        // A foreign pane_id is a forged row waiting to happen — refused and
        // audited like any command-class attempt.
        log(`REJECTED ${method} (pane outside the chief-crew namespace) id=${req?.id ?? "?"}`);
        audit({ actor: String(req?.params?.agent ?? "firstmate"), action_class: `refused:${method}`, target: String(paneId ?? "-"), decision: "DENY", origin: "spawned-crew" });
        rejectWith(client, req?.id, "invalid", "pane outside the chief-crew namespace");
        return;
      }
      // Identity re-issue at forward time: the proxy's own source; forward-time
      // seq on the monotonic stream (GT rule 3). pane_id + agent ride through.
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
        /* fire-and-forget client errors are the client's problem */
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
            // hello; anything else is a rogue client.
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
      log(`listening on 127.0.0.1:${port} (upstream ${socketPath}, feed dir ${sessionsDir ?? "-"})`);
      try {
        audit({
          actor: "chief-proxy",
          action_class: "lifecycle.proxy-start",
          target: `127.0.0.1:${port}`,
          decision: "ALLOW",
          origin: "self",
        });
      } catch (e) {
        log(`FAIL CLOSED: audit write failed (${e?.code || e?.message}) — proxy not started`);
        try {
          server.close();
        } catch {
          /* down */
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
          addr: `${dialHost}:${port}`, // baked as HERDR_BROKER_ADDR for the container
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
        /* audit best-effort on the error path */
      }
      try {
        server.close();
      } catch {
        /* already down */
      }
      if (!resolved) {
        log(`FAIL CLOSED: bind 127.0.0.1 failed: ${e.code || e.message} — proxy not started`);
        resolved = true;
        resolve(undefined);
      }
    });
    function stop() {
      try {
        audit({ actor: "chief-proxy", action_class: "lifecycle.proxy-stop", target: "chief-proxy", decision: "ALLOW", origin: "self" });
      } catch {
        /* best-effort on teardown */
      }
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
    }
    server.listen(0, "127.0.0.1");
  });
}

// chiefProbe OPTIONS — the status heartbeat's channel probe (spec §5c): dial
// the proxy (host loopback), authenticate, pull the universe document — the
// live report-class census call end to end — inside slaMs. Resolves
// {ok, ms, error}: ok only when hello+feed+census all held the SLA.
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
        /* already gone */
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

// ─── CLI entry (chief.sh runs this module as a host subprocess) ────────────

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
  // The listener keeps the process alive (no unref — chief.sh owns the span).
}

if (isMain()) await chiefProxyMain();
