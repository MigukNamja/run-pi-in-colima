// Seam: the chief proxy (bin/lib/chief-proxy.mjs, build ticket #254). The
// chief-bridge spec (docs/specs/chief-bridge.md §3–§7) is the contract, so
// this suite drives the REAL shipped bytes over real loopback sockets with a
// fake herdr.sock upstream — the herdr-broker suite's proven shape. The spec
// bites pinned here:
//   - Plan B credential: a chief-scoped 256-bit token authenticates the
//     hello (constant-time); wrong-token and rogue-first-frame connections
//     are rejected, upstream stays silent;
//   - report-class allowlist: exactly the four Appendix-A methods forward
//     upstream, re-issued under the proxy's own source identity with a
//     forward-time seq on a monotonic stream; pane_id and agent ride through;
//   - the crew namespace guard: a report frame naming a pane outside
//     chief-crew-* is refused (no forged herdr rows) and audited;
//   - command-class methods (send_text, agent.start, server.stop) and every
//     unknown method are refused AND audited — the connection stays usable;
//   - chief.feed serves the universe document (census via the injectable
//     read-only census read + pi-session tails under the §7 caps: 40
//     lines/8 KiB per transcript, 24 h window, 256 KiB per pull) without any
//     upstream dial;
//   - the audit log: one JSONL line per action at the single choke point,
//     {ts, seq, actor, action_class, target, decision, origin} shape,
//     seq-continuity on read (chiefAuditVerify), 1000-line keep-previous
//     rotation;
//   - bind discipline: always 127.0.0.1 ephemeral; missing socket path or
//     audit path fails closed (resolve undefined, never widened);
//   - the status channel probe (chiefProbe) measures hello+feed+census end
//     to end and honors the SLA.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AUDIT_SEGMENT_LINES,
  CREW_PANE_RE,
  FEED_METHOD,
  FEED_TAIL_BYTES,
  FEED_TAIL_LINES,
  HELLO_METHOD,
  REPORT_METHODS,
  chiefAuditAppend,
  chiefAuditLast,
  chiefAuditVerify,
  buildUniverseFeed,
  chiefProbe,
  constantTimeEqual,
  startChiefProxy,
} from "../bin/lib/chief-proxy.mjs";

const TOKEN_A = "a".repeat(64);
const TOKEN_B = "b".repeat(64);

// A fake herdr.sock upstream (unix socket) that records every frame and
// answers each with one NDJSON line.
async function fakeUpstream(dir) {
  const path = join(dir, "fake.sock");
  const frames = [];
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const frame = JSON.parse(line);
        frames.push(frame);
        client.write(`${JSON.stringify({ id: frame.id, result: { ok: true } })}\n`);
      }
    });
  });
  await new Promise((res) => server.listen(path, res));
  server.unref(); // never the reason the test process hangs open
  const framesOut = frames;
  return {
    path,
    get frames() {
      return framesOut;
    },
    close: () => {
      server.close();
      server.closeAllConnections?.();
      try {
        rmSync(path);
      } catch {
        /* gone */
      }
    },
  };
}

// A frame-speaking client: hello first, then sequential requests; each
// reply lands in `replies` and request(id, …) returns the reply that ANSWERED
// it (waits until the reply count passes the pre-request mark — never a
// stale reply).
function feedClient(port, token) {
  const replies = [];
  let buf = "";
  let waiter = null;
  const pump = () => {
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      replies.push(JSON.parse(line));
      if (waiter) {
        const w = waiter;
        waiter = null;
        w();
      }
    }
  };
  const api = {
    replies,
    async connect() {
      api.socket = net.createConnection({ host: "127.0.0.1", port });
      api.socket.setEncoding("utf8");
      api.socket.on("data", (d) => {
        buf += d;
        pump();
      });
      await new Promise((res) => api.socket.on("connect", res));
      api.writeLine({ id: "h1", method: HELLO_METHOD, params: { token } });
      await api.waitForCount(1);
    },
    waitForCount(n, timeoutMs = 2000) {
      if (replies.length >= n) return Promise.resolve();
      return new Promise((res, rej) => {
        const t = setTimeout(() => {
          waiter = null;
          rej(new Error(`only ${replies.length}/${n} replies in time`));
        }, timeoutMs);
        waiter = () => {
          if (replies.length >= n) {
            clearTimeout(t);
            res();
          }
        };
      });
    },
    async request(id, method, params) {
      const before = replies.length;
      api.writeLine({ id, method, params });
      await api.waitForCount(before + 1);
      return replies[replies.length - 1];
    },
    writeLine(o) {
      api.socket.write(`${JSON.stringify(o)}\n`);
    },
    destroy() {
      api.socket?.destroy();
    },
  };
  return api;
}

function auditLines(auditPath) {
  return readFileSync(auditPath, "utf8")
    .trim()
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

test("chief proxy: report-class frames forward re-issued (chief source, forward-time seq, pane+agent preserved); command-class and unknown are refused and audited; connection stays usable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefproxy-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const up = await fakeUpstream(dir);
    const proxy = await startChiefProxy({ socketPath: up.path, auditPath, token: TOKEN_A, log: () => {} });
    assert.ok(proxy, "the proxy starts against a live upstream");
    try {
      const c = feedClient(proxy.port, TOKEN_A);
      await c.connect();

      // 1. An allowed crew report forwards — identity re-issued upstream.
      const r1 = await c.request("m1", "pane.report_agent", {
        pane_id: "chief-crew-scout",
        source: "custom:evil-should-not-survive",
        agent: "pi",
        seq: 1, // the fork's little seq — must die at the forward
        state: "working",
      });
      assert.ok(!r1.error, "report accepted");
      assert.equal(up.frames.length, 1);
      const fwd = up.frames[0];
      assert.equal(fwd.method, "pane.report_agent");
      assert.equal(fwd.params.source, "custom:chief-v1", "the proxy re-issues its OWN broker identity upstream (Appendix A ask 3 relay contract)");
      assert.equal(fwd.params.pane_id, "chief-crew-scout", "pane_id rides through (crew panes are real reported rows)");
      assert.equal(fwd.params.agent, "pi", "the crew agent label rides through");
      assert.ok(fwd.params.seq > 1 && Number.isInteger(fwd.params.seq), "forward-time seq claimed by the proxy, not the client's");

      // 2. Command-class calls are refused + audited; the CONNECTION STAYS USABLE.
      const r2 = await c.request("m2", "send_text", { pane_id: "chief-crew-scout", text: "evil" });
      assert.ok(r2.error, "command-class refused");
      assert.equal(r2.error.code, "method_not_allowed");
      const r3 = await c.request("m3", "server.stop", {});
      assert.equal(r3.error?.code, "method_not_allowed", "command-class server.stop refused");
      const r4 = await c.request("m4", "pane.release_agent", { pane_id: "chief-crew-scout", agent: "pi" });
      assert.ok(!r4.error, "release-agent forwards");
      assert.equal(up.frames.filter((f) => f.method === "pane.release_agent").length, 1, "the connection survived the refusals — refusal is per-frame, not per-connection");

      // 3. Unknown method refused; 4. forged FOREIGN pane refused.
      const r5 = await c.request("m5", "totally.unknown", {});
      assert.equal(r5.error?.code, "method_not_allowed");
      const r6 = await c.request("m6", "pane.report_agent", { pane_id: "foreign-agent-pane", agent: "forged", state: "working" });
      assert.equal(r6.error?.code, "invalid", "a pane OUTSIDE the chief-crew namespace can never cross — no forged foreign rows");
      assert.equal(up.frames.filter((f) => f.params?.pane_id === "foreign-agent-pane").length, 0);

      // 5. pane.report_metadata + pane.report_agent_session pass the allowlist.
      await c.request("m7", "pane.report_metadata", { pane_id: "chief-crew-scout", agent: "pi", metadata: { k: "v" } });
      const m = up.frames.find((f) => f.method === "pane.report_metadata");
      assert.equal(m?.params?.source, "custom:chief-v1");
      await c.request("m8", "pane.report_agent_session", { pane_id: "chief-crew-scout", agent: "pi" });
      assert.ok(up.frames.some((f) => f.method === "pane.report_agent_session"), "the fourth Appendix-A method forwards");

      // The audit log holds the whole story in §6 shape: one line per action,
      // ALLOW per forwarded frame, DENY per refusal, seq continuous.
      const lines = auditLines(auditPath);
      const proxyStart = lines.find((l) => l.action_class === "lifecycle.proxy-start");
      assert.ok(proxyStart && proxyStart.decision === "ALLOW" && proxyStart.origin === "self", "§10: the chosen port is recorded in the audit log at startup");
      assert.match(proxyStart.target, /^127\.0\.0\.1:\d+$/, "the bind is loopback, never wide");
      const allows = lines.filter((l) => l.decision === "ALLOW" && l.origin === "spawned-crew");
      assert.equal(allows.length, 4, "one ALLOW per forwarded report-class frame");
      for (const a of allows) assert.match(a.action_class, /^report-class:pane\./);
      const denies = lines.filter((l) => l.decision === "DENY");
      assert.equal(denies.filter((d) => d.action_class === "refused:send_text").length, 1, "send_text refusal audited");
      assert.equal(denies.filter((d) => d.action_class === "refused:server.stop").length, 1, "server.stop refusal audited");
      assert.equal(denies.filter((d) => d.action_class === "refused:totally.unknown").length, 1, "unknown-method refusal audited");
      assert.equal(denies.filter((d) => d.action_class === "refused:pane.report_agent" && d.target === "foreign-agent-pane").length, 1, "namespace-guard refusal audited");
      // §6 shape on every line: {ts, seq, actor, action_class, target, decision, origin}.
      for (const l of lines) {
        assert.ok(l.ts && typeof l.seq === "number" && l.actor && l.action_class && "target" in l && l.decision && l.origin);
        assert.ok(["ALLOW", "DENY"].includes(l.decision));
        assert.ok(["spawned-crew", "observation", "self"].includes(l.origin));
      }
      assert.deepEqual(chiefAuditVerify(auditPath), { ok: true, reason: "" }, "seq continuity holds on read");
      c.destroy();
    } finally {
      proxy.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chief proxy auth: wrong token rejected, rogue first frame closed, unparseable hello closed — every class audited as DENY, herdr.sock never dialed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefauth-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const up = await fakeUpstream(dir);
    let logLines = [];
    const proxy = await startChiefProxy({ socketPath: up.path, auditPath, token: TOKEN_A, log: (m) => logLines.push(m) });
    assert.ok(proxy);
    try {
      // wrong token: connection ends unauthorized, no data surface follows
      // (test clients must CONSUME their socket — a paused client never even
      // emits close on a server destroy, which is a client artifact, not a
      // proxy one; the container's fork always reads its socket)
      const bad = net.createConnection({ host: "127.0.0.1", port: proxy.port });
      bad.resume();
      let badRejected = "";
      let badClosed = false;
      bad.on("data", (d) => {
        badRejected += d;
      });
      bad.on("close", () => {
        badClosed = true;
      });
      await new Promise((res) => bad.on("connect", res));
      bad.write(`${JSON.stringify({ id: "b1", method: HELLO_METHOD, params: { token: TOKEN_B } })}\n`);
      await new Promise((res) => bad.on("close", res));
      assert.match(badRejected, /unauthorized/, "the wrong token is named in the rejection frame");
      assert.ok(badClosed, "the connection closed");

      // rogue first frame (a non-hello frame even with a method that WOULD be allowed)
      const raw = net.createConnection({ host: "127.0.0.1", port: proxy.port });
      raw.resume();
      let rogueClosed = false;
      await new Promise((res) => raw.on("connect", res));
      raw.on("close", () => {
        rogueClosed = true;
      });
      raw.write(`${JSON.stringify({ id: "rogue", method: "pane.report_agent", params: { pane_id: "chief-crew-x", state: "working" } })}\n`);
      await new Promise((res) => raw.on("close", res));
      assert.ok(rogueClosed, "rogue clients are destroyed without a forward");

      // garbage line
      const raw2 = net.createConnection({ host: "127.0.0.1", port: proxy.port });
      raw2.resume();
      let junkClosed = false;
      await new Promise((res) => raw2.on("connect", res));
      raw2.on("close", () => {
        junkClosed = true;
      });
      raw2.write("not json at all\n");
      await new Promise((res) => raw2.on("close", res));
      assert.ok(junkClosed, "unparseable hello closes");

      const denies = auditLines(auditPath).filter((l) => l.decision === "DENY");
      assert.ok(denies.some((d) => d.action_class === "auth:hello"), "bad-token hello audited");
      assert.ok(denies.some((d) => d.action_class === "frame:unparseable"), "unparseable hello audited");
      assert.equal(up.frames.length, 0, "NOTHING reached herdr.sock from unauthenticated connections — even the refusal paths are upstream-silent");
      assert.ok(logLines.some((l) => /REJECTED/.test(l)), "the operator log names every rejection (the broker's audit-trail idiom)");
    } finally {
      proxy.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chief.feed serves the universe document: census + transcript tails under the §7 caps — no upstream dial for feed pulls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chieffeed-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const up = await fakeUpstream(dir);
    // Sessions dir: one fresh transcript (tailable jsonl), one stale (24h+),
    // one non-jsonl, one huge (byte cut) — the §7 shapes.
    const sessions = join(dir, "pi-sessions");
    mkdirSync(sessions);
    const manyLines = Array.from({ length: 200 }, (_, i) => `${i}:${"x".repeat(200)}`).join("\n") + "\n";
    writeFileSync(join(sessions, "fresh-session.jsonl"), manyLines);
    writeFileSync(join(sessions, "stale-session.jsonl"), "old\n");
    writeFileSync(join(sessions, "notes.txt"), "not a transcript\n");
    writeFileSync(join(sessions, "giant-session.jsonl"), Array.from({ length: 5000 }, (_, i) => `line-${i}`).join("\n"));
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000); // utimesSync needs Date objects (raw numbers are misread)
    utimesSync(join(sessions, "stale-session.jsonl"), old, old); // outside the 24 h window

    let censusCalls = 0;
    const proxy = await startChiefProxy({
      socketPath: up.path,
      auditPath,
      token: TOKEN_A,
      sessionsDir: sessions,
      census: async () => {
        censusCalls += 1;
        return { ok: true, output: "PANE chief-crew-scout working\nPANE foreign-tui idle", error: "" };
      },
      log: () => {},
    });
    assert.ok(proxy);
    try {
      const c = feedClient(proxy.port, TOKEN_A);
      await c.connect();
      const before = up.frames.length;
      const r = await c.request("f1", FEED_METHOD, {});
      assert.ok(r.result?.universe, "the universe document is the feed reply's result");
      const u = r.result.universe;
      assert.ok(u.census?.ok && /foreign-tui/.test(u.census.output), "surface 1: the herdr census — including an external (non-crew) agent");
      const ids = u.sessions.map((s) => s.id);
      assert.ok(ids.includes("fresh-session"), "surface 2: the fresh transcript tail is in");
      assert.ok(!ids.includes("stale-session"), "the 24 h read window holds");
      assert.ok(!ids.includes("notes"), "only transcripts, never other files");
      const fresh = u.sessions.find((s) => s.id === "fresh-session");
      assert.ok(fresh.tail.split("\n").length <= FEED_TAIL_LINES, "the 40-line cap");
      assert.ok(Buffer.byteLength(fresh.tail, "utf8") <= FEED_TAIL_BYTES, "the 8 KiB cap (whichever smaller)");
      const giant = u.sessions.find((s) => s.id === "giant-session");
      assert.ok(giant.truncated, "an over-cap tail is marked truncated");
      assert.match(giant.tail, /line-49\d\d/, "the giant tail keeps the LAST lines, not the first");
      assert.equal(up.frames.length, before, "the feed pull dialed herdr.sock ZERO times — the census input is the proxy's read-only census read");
      assert.equal(censusCalls, 1, "the census read ran exactly once per pull");

      // The pull is an ALLOW/observation line in the audit log (§6: every feed pull).
      const pulls = auditLines(auditPath).filter((l) => l.action_class === "universe-feed:pull");
      assert.equal(pulls.length, 1);
      assert.equal(pulls[0].decision, "ALLOW");
      assert.equal(pulls[0].origin, "observation");
      assert.match(pulls[0].target, /tails:2/);
      c.destroy();
    } finally {
      proxy.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chief.feed caps: the 256 KiB pull cap stops inclusion and marks the document feedTruncated", () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefcap-"));
  try {
    const sessions = join(dir, "pi-sessions");
    mkdirSync(sessions);
    // 40 transcripts of ~8 KiB × 40 lines each — the global 256 KiB cap trips long before all 40 fit.
    const tail = "y".repeat(FEED_TAIL_BYTES - 4) + "\n";
    for (let i = 0; i < 40; i++) writeFileSync(join(sessions, `s${i}.jsonl`), tail.repeat(FEED_TAIL_LINES));
    const feed = buildUniverseFeed({ sessionsDir: sessions, census: { ok: true, output: "c", error: "" } });
    assert.ok(feed.feedTruncated, "the pull-level cap stopped inclusion");
    assert.ok(feed.sessions.length < 40, "not every transcript fits the 256 KiB document");
    for (const s of feed.sessions) {
      assert.ok(s.tail.split("\n").length <= FEED_TAIL_LINES, "per-transcript line cap holds in every served tail");
      assert.ok(Buffer.byteLength(s.tail, "utf8") <= FEED_TAIL_BYTES, "per-transcript byte cap holds in every served tail");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("audit rotation: at 1000 lines the segment rotates to .1 (keep-previous) and the seq restarts; continuity breaks are detected", () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefrot-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    for (let i = 0; i < AUDIT_SEGMENT_LINES; i++) {
      chiefAuditAppend(auditPath, { actor: "t", action_class: "filler", target: "-", decision: "ALLOW", origin: "self" });
    }
    assert.equal(chiefAuditLast(auditPath).seq, AUDIT_SEGMENT_LINES, "seq counts up within the segment (1000 lines = a full segment)");
    const next = JSON.parse(chiefAuditAppend(auditPath, { actor: "t", action_class: "lifecycle.x", target: "-", decision: "ALLOW", origin: "self" }));
    assert.equal(next.seq, 1, "the seq restarts at 1 — the 1001st line started a fresh segment");
    assert.equal(chiefAuditVerify(auditPath, 20).ok, true, "the fresh segment verifies");
    assert.ok(readFileSync(`${auditPath}.1`, "utf8").includes("filler"), `the previous segment is kept as ${auditPath}.1`);
    // A tampered seq is DETECTED on read (§6: detection, not prevention). The
    // fresh segment holds one line — forge a second with a broken seq.
    const last = JSON.parse(readFileSync(auditPath, "utf8").trim().split("\n").pop());
    writeFileSync(
      auditPath,
      [
        JSON.stringify({ ...last, seq: 1 }),
        JSON.stringify({ ...last, seq: 99, actor: "t", action_class: "forged", target: "-", decision: "ALLOW", origin: "self" }),
      ].join("\n") + "\n",
    );
    const v = chiefAuditVerify(auditPath, 20);
    assert.equal(v.ok, false);
    assert.match(v.reason, /seq discontinuity/);
    // And an unparseable line is detected too.
    writeFileSync(auditPath, JSON.stringify({ ...last, seq: 1 }) + "\ngarbage{\n");
    assert.match(chiefAuditVerify(auditPath, 20).reason, /unparseable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fail-closed wiring: no upstream socket path or no audit path starts nothing; a dead upstream degrades forwards, not the bind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chieffclosed-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const noSock = await startChiefProxy({ socketPath: "", auditPath, token: TOKEN_A, log: () => {} });
    assert.equal(noSock, undefined, "no herdr.sock path → no proxy");
    const noAudit = await startChiefProxy({ socketPath: join(dir, "unused.sock"), auditPath: "", token: TOKEN_A, log: () => {} });
    assert.equal(noAudit, undefined, "D3: no audit log, no proxy — the log is the only evidence");

    // A socket file that exists at start but dies later: the bind holds, a
    // forward gets a synthesized upstream_failed frame (the feed still serves).
    const up = await fakeUpstream(dir);
    const proxy = await startChiefProxy({ socketPath: up.path, auditPath, token: TOKEN_A, sessionsDir: dir, census: async () => ({ ok: true, output: "c", error: "" }), log: () => {} });
    assert.ok(proxy, "the proxy binds on loopback regardless of upstream state (dial is lazy, per-frame)");
    up.close();
    try {
      const c = feedClient(proxy.port, TOKEN_A);
      await c.connect();
      const r = await c.request("u1", "pane.report_agent", { pane_id: "chief-crew-scout", agent: "pi", state: "working" });
      assert.equal(r.error?.code, "upstream_failed", "a dead upstream is a synthesized error frame, never a wedge");
      const f = await c.request("f1", FEED_METHOD, {});
      assert.ok(f.result?.universe, "observation survives an upstream outage (the census read is independent of herdr.sock)");
      c.destroy();
    } finally {
      proxy.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chiefProbe: end-to-end hello+feed+census inside the SLA; a wrong token, a degraded census or a dead proxy reads not-ok (process-alive ≠ channel-alive)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefprobe-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const up = await fakeUpstream(dir);
    const proxy = await startChiefProxy({
      socketPath: up.path,
      auditPath,
      token: TOKEN_A,
      census: async () => ({ ok: true, output: "census", error: "" }),
      log: () => {},
    });
    assert.ok(proxy);
    try {
      const good = await chiefProbe({ port: proxy.port, token: TOKEN_A, slaMs: 3000 });
      assert.equal(good.ok, true, `the channel probe holds end to end (${good.error})`);
      assert.ok(good.ms < 3000, "the probe measured a real round trip under the SLA");
      const badTok = await chiefProbe({ port: proxy.port, token: TOKEN_B, slaMs: 3000 });
      assert.equal(badTok.ok, false, "a wrong token is a failed heartbeat, never a silent ok");
      assert.match(badTok.error, /unauthorized/);
      const dead = await chiefProbe({ port: 1, token: TOKEN_A, slaMs: 400 });
      assert.equal(dead.ok, false, "a dead proxy is a failed heartbeat");
    } finally {
      proxy.stop();
    }

    // A degraded census reads NOT OK through an otherwise healthy channel:
    const proxy2 = await startChiefProxy({
      socketPath: up.path,
      auditPath,
      token: TOKEN_A,
      census: async () => ({ ok: false, output: "", error: "herdr agent list failed" }),
      log: () => {},
    });
    assert.ok(proxy2);
    try {
      const degraded = await chiefProbe({ port: proxy2.port, token: TOKEN_A, slaMs: 3000 });
      assert.equal(degraded.ok, false, "status is truthful: census-not-ok is DEGRADED, never bare-up");
      assert.match(degraded.error, /census/);
    } finally {
      proxy2.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shapes: CREW_PANE_RE admits exactly the chief-crew namespace; token compare is digest-constant-time; the report-class surface is exactly the four Appendix-A methods", () => {
  for (const ok of ["chief-crew-scout", "chief-crew-research.1", "chief-crew-a_b-c"]) assert.match(ok, CREW_PANE_RE);
  for (const no of ["chief-crew-", "foreign", "chief-crew-slash/no", `chief-crew-${"x".repeat(65)}`, "", "CHIEF-CREW-X"]) assert.doesNotMatch(no, CREW_PANE_RE);
  assert.deepEqual(
    [...REPORT_METHODS].sort(),
    ["pane.release_agent", "pane.report_agent", "pane.report_agent_session", "pane.report_metadata"],
  );
  assert.equal(constantTimeEqual("same", "same"), true);
  assert.equal(constantTimeEqual("same", "different-length"), false);
  assert.equal(constantTimeEqual("", ""), true);
});
