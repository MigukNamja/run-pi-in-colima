import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "../../test/lib/tsx-runtime.mjs";

const tsxSkip = tsxSkipOption();

const BROKER_SRC = resolve(import.meta.dirname, "..", "src", "herdr-broker.mjs");
const LIVE_MODULE = resolve(import.meta.dirname, "..", "..", ".sandcastle", "herdr-broker.mjs");
const TPL_TUI_MTS = resolve(import.meta.dirname, "..", "..", "tui-run", "src", "tui.mts.tpl");
const LIVE_TUI = resolve(import.meta.dirname, "..", "..", ".sandcastle", "tui.mts");
const FORK = resolve(import.meta.dirname, "..", "..", ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");

const PANE = "pane-test";
const SOURCE = "custom:pi-colima";
const AGENT = "pi";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeUpstream(sockPath) {
  const seen = [];
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      seen.push(JSON.parse(line));
      client.write(`${JSON.stringify({ id: JSON.parse(line).id, result: { ok: true } })}\n`);
    });
    client.on("error", () => {});
  });
  return new Promise((resolveUp) => {
    server.listen(sockPath, () => resolveUp({ server, seen }));
  });
}

function talk(port, frames, { timeoutMs = 1500, expect = 0 } = {}) {
  return new Promise((res) => {
    const sock = net.createConnection({ host: "127.0.0.1", port });
    const lines = [];
    let buf = "";
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
      }
      res({ lines, closedByServer: closed });
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    sock.on("error", () => {});
    sock.on("connect", () => {
      for (const f of frames) sock.write(`${JSON.stringify(f)}\n`);
    });
    sock.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        lines.push(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
      if (expect > 0 && lines.length >= expect) finish();
    });
    sock.on("close", () => finish());
  });
}

function collectClient(port) {
  const s = net.createConnection({ host: "127.0.0.1", port });
  s.lines = [];
  let buf = "";
  s.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      s.lines.push(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  });
  s.on("error", () => {});
  return s;
}

function flood(port, totalBytes, { chunkSize = 16 * 1024, timeoutMs = 3000 } = {}) {
  return new Promise((res) => {
    const sock = net.createConnection({ host: "127.0.0.1", port });
    const lines = [];
    let buf = "";
    let done = false;
    const finish = (closedByServer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
      }
      res({ lines, closedByServer });
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    sock.on("error", () => {});
    sock.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        lines.push(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    });
    sock.on("close", () => finish(true));
    sock.on("connect", () => {
      const chunk = Buffer.alloc(chunkSize, 0x78);
      let sent = 0;
      const pump = () => {
        while (sent < totalBytes && sock.write(chunk)) sent += chunkSize;
      };
      pump();
      sock.on("drain", pump);
    });
  });
}

async function startBroker(mod, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  const logLines = [];
  const broker = await mod.startHerdrBroker({
    socketPath: sockPath,
    paneId: PANE,
    dialHost: "192.168.5.2",
    log: (line) => logLines.push(line),
    ...overrides,
  });
  assert.ok(broker, "broker must start with a socket path and a pane id");
  return { broker, upstream, logLines, dir, sockPath, cleanup: () => upstream.server.close() };
}

const hello = (token) => ({ id: "h1", method: "broker.hello", params: { token } });
const report = (over = {}) => {
  const { id, ...params } = over;
  return {
    id: id ?? "r1",
    method: "pane.report_agent",
    params: { pane_id: "FORGED", source: "rogue", agent: "evil", state: "working", seq: 1, ...params },
  };
};
const awaitUpstream = async (upstream, n) => {
  const deadline = Date.now() + 2000;
  while (upstream.seen.length < n && Date.now() < deadline) await sleep(25);
};

test("shipped module exists live, byte-identical to the herdr folder source", () => {
  assert.equal(readFileSync(LIVE_MODULE, "utf8"), readFileSync(BROKER_SRC, "utf8"), "live .sandcastle/herdr-broker.mjs must stay byte-identical to herdr/src/herdr-broker.mjs");
});

test("#409: the public surface is frozen — the split may move code, never rename or drop an export", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const surface = Object.fromEntries(Object.keys(mod).sort().map((k) => [k, typeof mod[k]]));
    assert.deepEqual(surface, {
      ALLOWED_METHODS: "object",
      ALLOWED_STATES: "object",
      CONTAINER_INSPECT_TIMEOUT_MS: "number",
      CONTAINER_REMOVAL_POLL_MS: "number",
      CONTAINER_SESSION_DIR: "string",
      DEFAULT_MAX_BUFFER_BYTES: "number",
      DEFAULT_MAX_CONNECTIONS: "number",
      DEFAULT_MAX_FRAMES_PER_CONNECTION: "number",
      HELLO_METHOD: "string",
      RESUME_HINT: "string",
      STRIPPED_KEYS: "object",
      UPSTREAM_TIMEOUT_MS: "number",
      buildResumeArgv: "function",
      classifyInspectOutcome: "function",
      constantTimeEqual: "function",
      errorFrameLine: "function",
      generateToken: "function",
      resumeArgvRejection: "function",
      sanitizeReport: "function",
      sessionPaths: "function",
      sessionPrefixHolds: "function",
      startHerdrBroker: "function",
    });
    assert.deepEqual([...mod.ALLOWED_METHODS], ["pane.report_agent", "pane.release_agent"]);
    assert.deepEqual([...mod.ALLOWED_STATES], ["idle", "working", "blocked", "unknown"]);
    assert.deepEqual([...mod.STRIPPED_KEYS], ["agent_session_id", "agent_session_path", "resume_argv"]);
    assert.equal(mod.HELLO_METHOD, "broker.hello");
    assert.equal(mod.CONTAINER_INSPECT_TIMEOUT_MS, 5000);
    assert.equal(mod.CONTAINER_REMOVAL_POLL_MS, 10000);
    assert.equal(mod.UPSTREAM_TIMEOUT_MS, 5000);
    assert.equal(mod.DEFAULT_MAX_CONNECTIONS, 16);
    assert.equal(mod.DEFAULT_MAX_FRAMES_PER_CONNECTION, 128);
    assert.equal(mod.DEFAULT_MAX_BUFFER_BYTES, 1048576);
    assert.equal(mod.CONTAINER_SESSION_DIR, "/home/agent/workspace/.sandcastle/pi-sessions");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#409: a broker that skips a factory fails loudly at start, never at the first frame", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const siblings = dirname(BROKER_SRC);
    const { createContext, assertWired, WIRED_SLOTS } = await import(pathToFileURL(join(siblings, "herdr-broker-context.mjs")).href);
    const ctx = createContext({ socketPath: join(dir, "s.sock"), paneId: "p" });
    assert.throws(() => assertWired(ctx), /broker wiring incomplete: /, "a bare context must be refused, not used");
    assert.ok(WIRED_SLOTS.includes("handleRequest") && WIRED_SLOTS.includes("stop"), "the slot list covers the late-bound request gate and the listener lifecycle");
    const { attachAuth } = await import(pathToFileURL(join(siblings, "herdr-broker-auth.mjs")).href);
    const { attachPauseGate } = await import(pathToFileURL(join(siblings, "herdr-broker-pause.mjs")).href);
    attachAuth(ctx);
    attachPauseGate(ctx);
    const err = (() => {
      try {
        assertWired(ctx);
        return null;
      } catch (e) {
        return e;
      }
    })();
    assert.ok(err instanceof TypeError, "a partial wiring must still throw");
    assert.ok(!/handleHello|pause|resume/.test(err.message), `the throw must name only the slots actually missing, got: ${err.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("token: 256 random bits per call, never reused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const t1 = mod.generateToken();
    const t2 = mod.generateToken();
    assert.match(t1, /^[0-9a-f]{64}$/, "256-bit hex token");
    assert.notEqual(t1, t2, "tokens must be fresh per call (rotation is structural, spec §3.3)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("constant-time compare: equal passes, mismatch fails, length skew burns the same work and fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.constantTimeEqual("abc", "abc"), true);
    assert.equal(mod.constantTimeEqual("abc", "abd"), false);
    assert.equal(mod.constantTimeEqual("abc", "abcdef"), false, "length mismatch must not throw");
    assert.equal(mod.constantTimeEqual(undefined, "abc"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizer: forced rewrite of pane/source/agent/seq regardless of frame contents", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const r = mod.sanitizeReport(report({ message: "hi" }).params, {
      paneId: PANE,
      source: SOURCE,
      agent: AGENT,
      nextSeq: () => 12345,
      requireState: true,
    });
    assert.ok(r.ok);
    assert.equal(r.params.pane_id, PANE, "forged pane must be rewritten");
    assert.equal(r.params.source, SOURCE, "forged source must be rewritten");
    assert.equal(r.params.agent, AGENT, "forged agent must be rewritten");
    assert.equal(r.params.seq, 12345, "forged seq must be rewritten");
    assert.equal(r.params.state, "working", "state passes the enum");
    assert.equal(r.params.message, "hi", "message passes through");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizer: double strip — session/resume metadata cannot cross the broker (broker side)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const r = mod.sanitizeReport(
      report({
        agent_session_id: "sid",
        agent_session_path: "/host/repo/.sandcastle/pi-sessions/x.jsonl",
        resume_argv: ["docker", "exec"],
      }).params,
      { paneId: PANE, source: SOURCE, agent: AGENT, nextSeq: () => 1, requireState: true },
    );
    assert.ok(r.ok);
    for (const key of mod.STRIPPED_KEYS) {
      assert.ok(!(key in r.params), `${key} must be stripped broker-side (spec §3.5 double strip)`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sanitizer: state-enum validation — every enum state passes, junk is refused, report frames require state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const ctx = { paneId: PANE, source: SOURCE, agent: AGENT, nextSeq: () => 1, requireState: true };
    for (const state of ["idle", "working", "blocked", "unknown"]) {
      const r = mod.sanitizeReport(report({ state }).params, ctx);
      assert.ok(r.ok, `state ${state} must pass the enum`);
    }
    const bad = mod.sanitizeReport(report({ state: "evil" }).params, ctx);
    assert.equal(bad.ok, false, "junk state must be refused");
    const missing = mod.sanitizeReport({ pane_id: PANE, source: SOURCE, agent: AGENT, seq: 1 }, ctx);
    assert.equal(missing.ok, false, "report frame without state must be refused");
    const rel = mod.sanitizeReport({ pane_id: PANE, source: SOURCE, agent: AGENT, seq: 1 }, {
      paneId: PANE, source: SOURCE, agent: AGENT, nextSeq: () => 1, requireState: false,
    });
    assert.ok(rel.ok, "release frame without state is admissible");
    assert.equal(mod.sanitizeReport("junk", ctx).ok, false, "non-object params refused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("allowlist: exactly pane.report_agent + pane.release_agent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.deepEqual([...mod.ALLOWED_METHODS].sort(), ["pane.release_agent", "pane.report_agent"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fail-closed: missing socket path or pane id → no broker, nothing listening", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const logs = [];
    const gone1 = await mod.startHerdrBroker({ socketPath: "", paneId: PANE, log: (l) => logs.push(l) });
    assert.equal(gone1, undefined, "no HERDR_SOCKET_PATH → broker does not start (spec §3.2)");
    const gone2 = await mod.startHerdrBroker({ socketPath: join(dir, "x.sock"), paneId: "", log: (l) => logs.push(l) });
    assert.equal(gone2, undefined, "no pane id → broker does not start");
    assert.ok(logs.some((l) => l.includes("FAIL CLOSED")), "fail-closed must be a loud log line");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("end-to-end over loopback: hello admits the connection, the forged report reaches herdr.sock rewritten, the ack is relayed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      const r = await talk(broker.port, [
        hello(broker.token),
        report({
          agent_session_path: "/host/repo/.sandcastle/pi-sessions/x.jsonl",
          resume_argv: ["docker", "exec", "-it"],
        }),
      ], { expect: 2 });
      assert.deepEqual(JSON.parse(r.lines[0]), { id: "h1", result: { ok: true } }, "hello ack");
      assert.deepEqual(JSON.parse(r.lines[1]), { id: "r1", result: { ok: true } }, "herdr's ack relayed verbatim");
      assert.equal(upstream.seen.length, 1, "exactly one frame forwarded upstream");
      const fwd = upstream.seen[0];
      assert.equal(fwd.method, "pane.report_agent");
      assert.equal(fwd.params.pane_id, PANE, "pane forced");
      assert.equal(fwd.params.source, SOURCE, "source forced");
      assert.equal(fwd.params.agent, AGENT, "agent forced");
      assert.ok(!( "agent_session_path" in fwd.params), "session path stripped broker-side");
      assert.ok(!("resume_argv" in fwd.params), "resume_argv stripped broker-side");
      assert.equal(typeof fwd.params.seq, "number");
      assert.ok(fwd.params.seq > Date.now() - 60_000 && fwd.params.seq < 1e13, `seq rewritten to the broker's ms scale at forward time (got ${fwd.params.seq})`);
      assert.ok(logLines.some((l) => l.includes(`-> pane.report_agent state=working seq=${fwd.params.seq} pane=${PANE}`)), "every forward is logged (audit trail, spec §7)");
      assert.ok(logLines.some((l) => l.includes("connection authenticated")));
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("audit trail (spec §7, #68): every forward — state reports AND the restore leg's pane.report_agent_session — emits one line with method/state/seq/pane post-rewrite; every rejection emits kind+method; held frames emit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, {
      sessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
      containerRemovalPollMs: 0,
    });
    writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
    writeFileSync(join(sessionsDir, "s1.jsonl"), "{}\n");
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 2);
      const forwards = logLines.filter((l) => l.startsWith("-> "));
      assert.ok(
        forwards.some((l) => l.startsWith("-> pane.report_agent ") && l.includes("state=working") && l.includes(`pane=${PANE}`)),
        "the state-report forward is audited with method/state/pane",
      );
      const metaLine = forwards.find((l) => l.startsWith("-> pane.report_agent_session "));
      assert.ok(metaLine, "the restore leg's session forward is audited by the same rule (every forward, §7)");
      assert.ok(/seq=\d+/.test(metaLine), "the audited forward carries its post-rewrite seq");
      assert.ok(metaLine.includes(`pane=${PANE}`), "the audited forward carries the pane");

      await talk(broker.port, [hello(broker.token), { id: "m1", method: "pane.clear_agent_authority", params: {} }], { expect: 2 });
      await talk(broker.port, [hello(broker.token), report({ id: "bs", state: "evil" })], { expect: 2 });
      assert.ok(logLines.some((l) => l.includes("REJECTED pane.clear_agent_authority (disallowed)")), "disallowed-method rejection audited");
      assert.ok(logLines.some((l) => l.includes('REJECTED pane.report_agent (invalid: bad state "evil")')), "bad-state rejection audited");

      broker.pause();
      await talk(broker.port, [hello(broker.token), report({ id: "h1", state: "idle", seq: Date.now() * 1000 })], { timeoutMs: 600, expect: 1 });
      assert.ok(
        await waitFor(() => logLines.some((l) => l.startsWith("HELD pane.report_agent "))),
        "held frames are audited",
      );
      broker.resume();
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("seq gate: consecutive forwards get strictly increasing ms-scale seqs (fork's *1000 seqs never survive)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, cleanup } = await startBroker(mod);
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a" }), report({ id: "b" })], { expect: 3 });
      await awaitUpstream(upstream, 2);
      assert.equal(upstream.seen.length, 2);
      const [s1, s2] = [upstream.seen[0].params.seq, upstream.seen[1].params.seq];
      assert.ok(s2 > s1, "per-source seq must strictly increase (GT rule 3)");
      assert.ok(s1 < 1e13, `ms scale, not the fork's Date.now()*1000 (got ${s1})`);
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("negatives: wrong token → unauthorized + close; disallowed method → method_not_allowed, connection survives; bad/missing state → invalid", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      const wrong = await talk(broker.port, [hello("f".repeat(64)), report()]);
      assert.match(wrong.lines[0] ?? "", /unauthorized/, "bad token must get an unauthorized error frame");
      assert.equal(upstream.seen.length, 0, "nothing may be forwarded without auth");
      assert.ok(logLines.some((l) => l.includes("REJECTED connection (bad token)")));

      const rogue = await talk(broker.port, [report()]);
      assert.match(rogue.lines[0] ?? "", /unauthorized/, "non-hello first frame is a rogue client");
      assert.equal(upstream.seen.length, 0);

      const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
      await new Promise((r) => sock.on("connect", r));
      const lines = [];
      let buf = "";
      sock.on("data", (d) => {
        buf += d.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      sock.on("error", () => {});
      const send = (f) => sock.write(`${JSON.stringify(f)}\n`);
      send(hello(broker.token));
      await waitFor(() => lines.length >= 1);
      send({ id: "m1", method: "pane.clear_agent_authority", params: {} });
      await waitFor(() => lines.length >= 2);
      send(report({ id: "r9" }));
      await waitFor(() => lines.length >= 3);
      sock.destroy();
      assert.match(lines[0] ?? "", /"ok":true/, "hello ack");
      assert.match(lines[1] ?? "", /method_not_allowed/, "disallowed method rejected");
      assert.match(lines[2] ?? "", /"id":"r9"/, "the connection must survive a rejected frame");
      assert.equal(upstream.seen.length, 1, "only the allowed frame was forwarded");
      assert.ok(logLines.some((l) => l.includes("disallowed")));

      const bad = await talk(broker.port, [hello(broker.token), report({ id: "bs", state: "evil" })], { expect: 2 });
      assert.match(bad.lines[1] ?? "", /"code":"invalid"/);
      const missing = await talk(broker.port, [
        hello(broker.token),
        { id: "ms", method: "pane.report_agent", params: { pane_id: PANE, source: SOURCE, agent: AGENT, seq: 1 } },
      ], { expect: 2 });
      assert.match(missing.lines[1] ?? "", /"code":"invalid"/);
      assert.equal(upstream.seen.length, 1, "rejected reports never reach herdr.sock");
      assert.ok(logLines.some((l) => l.includes("bad state")), "bad-state rejection logged");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("per-connection frame cap: excess frames get cap_exceeded and the connection is closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, { maxFramesPerConnection: 3 });
    try {
      const frames = [hello(broker.token)];
      for (let i = 0; i < 5; i++) frames.push(report({ id: `f${i}` }));
      const r = await talk(broker.port, frames);
      await awaitUpstream(upstream, 3);
      assert.equal(upstream.seen.length, 3, "only the capped number of frames forwarded");
      const capLine = r.lines.find((l) => l.includes("cap_exceeded"));
      assert.ok(capLine, "cap_exceeded error frame sent");
      assert.ok(r.closedByServer, "the capped connection is closed by the server");
      assert.ok(logLines.some((l) => l.includes("per-connection cap")));
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("concurrent-connection cap: the overflow socket gets a cap_exceeded frame before the close", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, logLines, cleanup } = await startBroker(mod, { maxConnections: 2 });
    const sockets = [];
    try {
      for (let i = 0; i < 3; i++) sockets.push(collectClient(broker.port));
      await waitFor(() => {
        const refused = sockets.find((s) => s.lines.some((l) => l.includes("cap_exceeded")));
        return refused && (refused.destroyed || refused.readyState !== "open");
      });
      const refused = sockets.find((s) => s.lines.some((l) => l.includes("cap_exceeded")));
      assert.ok(refused, "the overflow connection gets an error frame — never silence (#420)");
      assert.match(refused.lines[0] ?? "", /concurrent-connection cap \(2\)/, "the frame names the enforced cap");
      assert.ok(refused.destroyed || refused.readyState !== "open", "the overflow connection is closed after its refusal");
      assert.ok(logLines.some((l) => l.includes("concurrent-connection cap")));
    } finally {
      for (const s of sockets) s.destroy();
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("concurrent-connection cap: closing a client frees its slot for the next connection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, cleanup } = await startBroker(mod, { maxConnections: 2 });
    const sockets = [];
    try {
      for (let i = 0; i < 2; i++) sockets.push(collectClient(broker.port));
      sockets[0].destroy();
      await sleep(80);
      const freed = collectClient(broker.port);
      sockets.push(freed);
      await sleep(80);
      assert.equal(freed.readyState, "open", "closing a client frees its slot for the next connection");
      assert.ok(!freed.lines.some((l) => l.includes("cap_exceeded")), "the admitted connection is served, never refused");
    } finally {
      for (const s of sockets) s.destroy();
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("upstream failure: a dead herdr.sock yields a synthesized upstream_failed frame, and the broker keeps serving", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "does-not-exist.sock"),
      paneId: PANE,
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    try {
      const r = await talk(broker.port, [hello(broker.token), report({ id: "u1" })], { expect: 2 });
      assert.match(r.lines[1] ?? "", /upstream_failed/, "error frame relayed to the client");
      assert.ok(logLines.some((l) => l.includes("upstream dial FAILED")), "upstream failure logged (engage signal #1 lives with the ladder, #67)");
      const again = await talk(broker.port, [hello(broker.token), report({ id: "u2" })], { expect: 2 });
      assert.match(again.lines[1] ?? "", /upstream_failed/, "broker keeps serving after an upstream failure");
    } finally {
      broker.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});


function silentUpstream(sockPath) {
  const server = net.createServer((client) => {
    client.on("data", () => {});
    client.on("error", () => {});
  });
  return new Promise((resolveUp) => server.listen(sockPath, () => resolveUp(server)));
}

function eofUpstream(sockPath) {
  const server = net.createServer((client) => {
    client.on("data", () => client.end());
    client.on("error", () => {});
  });
  return new Promise((resolveUp) => server.listen(sockPath, () => resolveUp(server)));
}

test("#298: a hung upstream times out into an upstream_timeout error frame — the client degrades promptly and the report counts as not accepted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const server = await silentUpstream(join(dir, "hung.sock"));
    try {
      const logLines = [];
      const broker = await mod.startHerdrBroker({
        socketPath: join(dir, "hung.sock"),
        paneId: PANE,
        upstreamTimeoutMs: 250,
        log: (l) => logLines.push(l),
      });
      assert.ok(broker);
      try {
        const r = await talk(broker.port, [hello(broker.token), report({ id: "t1" })], { timeoutMs: 1200, expect: 2 });
        assert.equal(r.lines.length, 2, "hello ack plus an error frame — no reply-less wedge");
        const err = JSON.parse(r.lines[1]);
        assert.equal(err.id, "t1", "the error frame answers the pending request's own id");
        assert.equal(err.error.code, "upstream_timeout", "the computed upstream_timeout error is relayed, not dropped");
        assert.match(err.error.message, /250ms/, "the message names the enforced reply deadline");
        assert.ok(logLines.some((l) => l.includes("state report NOT accepted upstream")), "the timed-out report is not accepted — resume reporting stays gated");
      } finally {
        broker.stop();
      }
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#298: a clean upstream end-of-stream yields an upstream_failed error frame, same shape as the dial-failure path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const server = await eofUpstream(join(dir, "eof.sock"));
    try {
      const logLines = [];
      const broker = await mod.startHerdrBroker({
        socketPath: join(dir, "eof.sock"),
        paneId: PANE,
        log: (l) => logLines.push(l),
      });
      assert.ok(broker);
      try {
        const r = await talk(broker.port, [hello(broker.token), report({ id: "e1" })], { timeoutMs: 1200, expect: 2 });
        assert.equal(r.lines.length, 2, "hello ack plus an error frame");
        const err = JSON.parse(r.lines[1]);
        assert.equal(err.id, "e1");
        assert.equal(err.error.code, "upstream_failed", "same error class as the dial-failure path");
        assert.match(err.error.message, /closed without a reply/);
        assert.ok(logLines.some((l) => l.includes("state report NOT accepted upstream")), "the unanswered report is not accepted — resume reporting stays gated");
      } finally {
        broker.stop();
      }
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#298: errorFrameLine is the one error-frame constructor — id passthrough, optional message, one wire line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.deepEqual(JSON.parse(mod.errorFrameLine("m9", "cap_exceeded")), { id: "m9", error: { code: "cap_exceeded" } });
    assert.deepEqual(JSON.parse(mod.errorFrameLine(undefined, "upstream_timeout", "no reply")), {
      id: "?",
      error: { code: "upstream_timeout", message: "no reply" },
    });
    assert.ok(mod.errorFrameLine("x", "y").endsWith("\n"), "newline-terminated for the NDJSON relay");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#302: inbound buffer cap — a huge newline-less record is refused pre-auth with the cap named, before any frame or token exists", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, { maxBufferBytes: 64 * 1024 });
    try {
      const r = await flood(broker.port, 512 * 1024);
      assert.equal(upstream.seen.length, 0, "nothing forwarded — the flood never became a frame");
      const capLine = r.lines.find((l) => l.includes("inbound_overflow"));
      assert.ok(capLine, "the refusal names the inbound buffer cap");
      assert.match(capLine, /inbound buffer exceeds 65536 bytes/, "the message names the enforced cap");
      assert.ok(r.closedByServer, "the over-cap connection is closed by the server");
      assert.ok(logLines.some((l) => l.includes("inbound buffer cap")), "the operator log names the refusal and the cap");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#302: inbound buffer cap bounds the unconsumed buffer, not total traffic — complete frames consumed as they arrive never trip it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, cleanup } = await startBroker(mod, { maxBufferBytes: 1024 });
    try {
      const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
      const lines = [];
      let rbuf = "";
      sock.on("error", () => {});
      sock.on("data", (d) => {
        rbuf += d.toString();
        let nl;
        while ((nl = rbuf.indexOf("\n")) >= 0) {
          lines.push(rbuf.slice(0, nl));
          rbuf = rbuf.slice(nl + 1);
        }
      });
      await new Promise((res) => sock.on("connect", res));
      sock.write(`${JSON.stringify(hello(broker.token))}\n`);
      for (let i = 0; i < 20; i++) {
        await sleep(5);
        sock.write(`${JSON.stringify(report({ id: `s${i}` }))}\n`);
      }
      await awaitUpstream(upstream, 20);
      assert.equal(upstream.seen.length, 20, "every complete frame forwarded — the stream's total traffic dwarfs the 1 KiB cap");
      assert.ok(!sock.destroyed, "the connection survived — the cap bounds the unconsumed buffer, not the stream");
      sock.destroy();
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#302: the inbound buffer cap default stays pinned — the broker ships 1 MiB pre-auth inbound buffering", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.DEFAULT_MAX_BUFFER_BYTES, 1024 * 1024, "the broker's default cap on pre-auth inbound buffering is 1 MiB");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("tier controls: pause holds allowed frames (hello still authenticates — the fork's redial must succeed), resume forwards the LATEST held frame with a fresh seq", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      broker.pause();
      broker.pause();
      const r1 = await talk(broker.port, [hello(broker.token), report({ id: "p1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 600 });
      assert.equal(upstream.seen.length, 0, "held frames must not reach herdr.sock (the fallback tier is the single writer, §5.3)");
      assert.equal(r1.lines.length, 1, "only the hello ack is relayed — the held frame waits");
      assert.ok(logLines.some((l) => l.includes("HELD pane.report_agent")), "the hold is loud in the log");
      await talk(broker.port, [hello(broker.token), report({ id: "p2", state: "blocked", seq: Date.now() * 1000 })], { timeoutMs: 600 });
      assert.equal(upstream.seen.length, 0);
      broker.resume();
      broker.resume();
      await awaitUpstream(upstream, 1);
      assert.equal(upstream.seen.length, 1, "exactly ONE held frame forwards — the latest");
      assert.equal(upstream.seen[0].params.state, "blocked", "latest-wins: the second held state replaces the first");
      assert.ok(upstream.seen[0].params.seq >= Date.now() - 60000, "the resumed frame re-claims a FRESH seq at forward time (GT rule 3 across the hold)");
      assert.ok(logLines.some((l) => l.includes("broker tier PAUSED")), "pause is loud");
      assert.ok(logLines.some((l) => l.includes("broker tier RESUMED")), "resume is loud");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#303: a displaced held frame is refused explicitly (superseded) — the displaced client gets an error frame, never silence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      broker.pause();
      const pa = talk(broker.port, [hello(broker.token), report({ id: "p1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 800, expect: 2 });
      await sleep(150);
      const pb = talk(broker.port, [hello(broker.token), report({ id: "p2", state: "blocked", seq: Date.now() * 1000 })], { timeoutMs: 2500, expect: 2 });
      const ra = await pa;
      assert.equal(ra.lines.length, 2, "the displaced client gets the hello ack plus exactly one refusal frame");
      const refusal = JSON.parse(ra.lines[1]);
      assert.equal(refusal.id, "p1", "the refusal answers the displaced request's own id");
      assert.equal(refusal.error.code, "superseded");
      assert.equal(upstream.seen.length, 0, "neither held frame reaches herdr.sock");
      assert.ok(logLines.some((l) => l.includes("REJECTED pane.report_agent (superseded) id=p1")), "the displacement refusal is audited");
      assert.ok(logLines.some((l) => l.startsWith("HELD pane.report_agent ")), "the surviving hold is still audited");
      broker.resume();
      await awaitUpstream(upstream, 1);
      assert.equal(upstream.seen[0].params.state, "blocked", "latest-wins holds: the surviving frame forwards on resume");
      const rb = await pb;
      assert.equal(rb.lines.length, 2, "the surviving client gets the hello ack plus the relayed upstream ack");
      assert.equal(JSON.parse(rb.lines[1]).id, "p2");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("#303: pausing with a held frame outstanding refuses that client (paused) — the hold never outlives the pause", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      broker.pause();
      const ph = talk(broker.port, [hello(broker.token), report({ id: "h1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 800, expect: 2 });
      await sleep(150);
      assert.equal(upstream.seen.length, 0, "the frame is held, not forwarded");
      broker.pause();
      const rh = await ph;
      assert.equal(rh.lines.length, 2, "the held client gets the hello ack plus exactly one refusal frame");
      const refusal = JSON.parse(rh.lines[1]);
      assert.equal(refusal.id, "h1", "the refusal answers the held request's own id");
      assert.equal(refusal.error.code, "paused");
      assert.ok(logLines.some((l) => l.includes("REJECTED pane.report_agent (paused) id=h1")), "the pause refusal is audited");
      assert.equal(upstream.seen.length, 0, "the refused frame never forwards");
      broker.resume();
      await sleep(80);
      assert.equal(upstream.seen.length, 0, "resume with an emptied hold forwards nothing");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("tier controls: pause drops the restore leg's authority — after resume the metadata re-reports only after the next ACCEPTED state report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, {
      sessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
      containerRemovalPollMs: 0,
    });
    writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
    writeFileSync(join(sessionsDir, "first.jsonl"), "{}\n");
    const metaFrames = () => upstream.seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      broker.pause();
      writeFileSync(join(sessionsDir, "second.jsonl"), "{}\n");
      await sleep(120);
      assert.equal(metaFrames().length, 1, "while paused the restore leg stays off (the engage release dropped the resume command, §5.2/§5.3)");
      broker.resume();
      await sleep(120);
      assert.equal(metaFrames().length, 1, "resume alone must not re-report metadata — re-gated on pane authority");
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 4);
      assert.ok(metaFrames().length >= 2, "the next accepted state report re-arms the restore leg");
      assert.match(metaFrames()[metaFrames().length - 1].params.agent_session_path, /second\.jsonl$/, "the re-report maps the newest observed session");
      assert.match(logLines.join("\n"), /broker tier PAUSED/, "the gate-off is loud");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("restore leg: an accepted release clears the paneHeld latch — no metadata for a new session until the next accepted state report (#420)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, {
      sessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
      containerRemovalPollMs: 0,
    });
    writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
    writeFileSync(join(sessionsDir, "first.jsonl"), "{}\n");
    const metaFrames = () => upstream.seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");

      const rel = await talk(broker.port, [
        hello(broker.token),
        { id: "rel1", method: "pane.release_agent", params: { pane_id: PANE, seq: 1 } },
      ], { expect: 2 });
      assert.deepEqual(JSON.parse(rel.lines[1]), { id: "rel1", result: { ok: true } }, "the release is accepted upstream");
      await awaitUpstream(upstream, 3);

      writeFileSync(join(sessionsDir, "second.jsonl"), "{}\n");
      await sleep(150);
      assert.equal(metaFrames().length, 1, "no metadata after the release — the latch cleared, the restore leg is gated off");
      assert.match(logLines.join("\n"), /pane RELEASED upstream/, "the unlatch is loud");

      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { expect: 2 });
      await awaitUpstream(upstream, 5);
      assert.ok(metaFrames().length >= 2, "the next accepted state report re-arms the restore leg");
      assert.match(metaFrames()[metaFrames().length - 1].params.agent_session_path, /second\.jsonl$/, "the re-report maps the newest session");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

function holdAckUpstream(sockPath) {
  const seen = [];
  let releaseAck = () => {};
  const sessionAck = new Promise((r) => {
    releaseAck = r;
  });
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const frame = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        seen.push(frame);
        const ack = () => client.write(`${JSON.stringify({ id: frame.id, result: { ok: true } })}\n`);
        if (frame.method === "pane.report_agent_session") void sessionAck.then(ack);
        else ack();
      }
    });
    client.on("error", () => {});
  });
  return { seen, releaseAck, server, listen: () => new Promise((r) => server.listen(sockPath, r)) };
}

function restoreLegFixture(dir) {
  const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
  writeFileSync(join(sessionsDir, "only.jsonl"), "{}\n");
  return { sessionsDir, containerIdPath: join(dir, "sandbox-id") };
}

test("tier controls: pause between the session forward's send and its resolution — the late ack must not re-latch (the reclaimed tier re-reports after recovery)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const { seen, releaseAck, server, listen } = holdAckUpstream(join(dir, "herdr.sock"));
  try {
    await listen();
    const mod = await import(BROKER_SRC);
    const { sessionsDir, containerIdPath } = restoreLegFixture(dir);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "herdr.sock"),
      paneId: PANE,
      sessionsDir,
      containerIdPath,
      sessionPollMs: 20,
      containerRemovalPollMs: 0,
      log: (line) => logLines.push(line),
    });
    assert.ok(broker, "broker must start with a socket path and a pane id");
    const metaFrames = () => seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      const deadline = Date.now() + 2000;
      while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
      assert.ok(logLines.some((l) => l.includes("RESUME session observed")), "the poll observed the session file");
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 400, expect: 2 });
      await awaitUpstream({ seen }, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      broker.pause();
      await sleep(60);
      assert.equal(
        seen.length,
        2,
        "no forward may fire after the release — the metadata write is synchronous with the gate, only the ack crosses it",
      );
      releaseAck();
      await sleep(60);
      assert.equal(metaFrames().length, 1, "the resolution sends nothing upstream");
      assert.ok(logLines.some((l) => l.includes("latch dropped")), "the late ack is loud — dropped, not re-latched (§5.2/§5.3)");
      broker.resume();
      await sleep(80);
      assert.equal(metaFrames().length, 1, "resume alone must not re-report metadata — re-gated on pane authority");
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { timeoutMs: 400, expect: 2 });
      await awaitUpstream({ seen }, 4);
      assert.ok(metaFrames().length >= 2, "the reclaimed tier's resume metadata IS re-sent (a mid-flight re-latch would shadow it)");
      assert.match(metaFrames()[metaFrames().length - 1].params.agent_session_path, /only\.jsonl$/, "the re-report carries the same session");
    } finally {
      broker.stop();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("tier controls: pause AND resume both land inside the session ack's window — the latch still drops (paused is false again at resolution; the release generation carries it)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const { seen, releaseAck, server, listen } = holdAckUpstream(join(dir, "herdr.sock"));
  try {
    await listen();
    const mod = await import(BROKER_SRC);
    const { sessionsDir, containerIdPath } = restoreLegFixture(dir);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "herdr.sock"),
      paneId: PANE,
      sessionsDir,
      containerIdPath,
      sessionPollMs: 20,
      containerRemovalPollMs: 0,
      log: (line) => logLines.push(line),
    });
    assert.ok(broker, "broker must start with a socket path and a pane id");
    const metaFrames = () => seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      const deadline = Date.now() + 2000;
      while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
      assert.ok(logLines.some((l) => l.includes("RESUME session observed")), "the poll observed the session file");
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 400, expect: 2 });
      await awaitUpstream({ seen }, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      broker.pause();
      broker.resume();
      await sleep(40);
      assert.equal(seen.length, 2, "no forward may fire after the release");
      releaseAck();
      await sleep(60);
      assert.equal(metaFrames().length, 1, "the resolution sends nothing upstream");
      assert.ok(logLines.some((l) => l.includes("latch dropped")), "the late ack is loud even when the tier already recovered (§5.2/§5.3)");
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { timeoutMs: 400, expect: 2 });
      await awaitUpstream({ seen }, 4);
      assert.ok(metaFrames().length >= 2, "the reclaimed tier's resume metadata IS re-sent despite the in-window pause+resume");
      assert.match(metaFrames()[metaFrames().length - 1].params.agent_session_path, /only\.jsonl$/, "the re-report carries the same session");
    } finally {
      broker.stop();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("tier controls: pause + resume + a re-earning state report all land inside the session ack's window — the latch still drops and the session poll re-reports (#183)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const { seen, releaseAck, server, listen } = holdAckUpstream(join(dir, "herdr.sock"));
  try {
    await listen();
    const mod = await import(BROKER_SRC);
    const { sessionsDir, containerIdPath } = restoreLegFixture(dir);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "herdr.sock"),
      paneId: PANE,
      sessionsDir,
      containerIdPath,
      sessionPollMs: 20,
      containerRemovalPollMs: 0,
      log: (line) => logLines.push(line),
    });
    assert.ok(broker, "broker must start with a socket path and a pane id");
    const metaFrames = () => seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      const deadline = Date.now() + 2000;
      while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
      assert.ok(logLines.some((l) => l.includes("RESUME session observed")), "the poll observed the session file");
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 400, expect: 2 });
      await awaitUpstream({ seen }, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      broker.pause();
      broker.resume();
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { timeoutMs: 400, expect: 2 });
      await awaitUpstream({ seen }, 3);
      assert.equal(metaFrames().length, 1, "the re-earn's own metadata flush is metaInFlight-gated — no second forward yet");
      releaseAck();
      await sleep(80);
      assert.ok(logLines.some((l) => l.includes("latch dropped")), "the late ack is loud even after a full in-window re-earn (§5.2/§5.3)");
      const pollDeadline = Date.now() + 2000;
      while (metaFrames().length < 2 && Date.now() < pollDeadline) await sleep(10);
      assert.ok(metaFrames().length >= 2, "the session poll re-reports the reclaimed tier's resume metadata");
      assert.match(metaFrames()[metaFrames().length - 1].params.agent_session_path, /only\.jsonl$/, "the re-report carries the same session");
    } finally {
      broker.stop();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("engage signal #1 wiring: the onUpstreamFailure hook fires with the dial error when a forward fails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const failures = [];
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "does-not-exist.sock"),
      paneId: PANE,
      onUpstreamFailure: (code) => failures.push(code),
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "f1" })], { timeoutMs: 800, expect: 2 });
      await sleep(150);
      assert.equal(failures.length, 1, "the hook fires for the failed forward");
      assert.match(String(failures[0]), /ENOENT|ECONNREFUSED|EACCES/, "the hook carries the dial error code (the ladder hangs off this, §5.2)");
    } finally {
      broker.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("recovery rebind (§5.4): isListening tracks the listener; rebind restores the EXACT port the fork dials and serves again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, upstream, cleanup } = await startBroker(mod);
    try {
      assert.equal(broker.isListening(), true, "listening right after start");
      assert.equal(await broker.rebind(), true, "rebind while listening is a no-op");
      const baked = broker.port;
      broker.stop();
      assert.equal(broker.isListening(), false);
      let refused = false;
      for (let i = 0; i < 20 && !refused; i++) {
        await sleep(50);
        await new Promise((res) => {
          const s = net.createConnection({ host: "127.0.0.1", port: baked });
          s.on("error", (e) => {
            if (e.code === "ECONNREFUSED") refused = true;
            res();
          });
          s.on("connect", () => {
            s.destroy();
            res();
          });
        });
      }
      assert.ok(refused, "the down state is real before the rebind");
      assert.equal(await broker.rebind(), true, "rebind succeeds");
      assert.equal(broker.port, baked, "the rebind must restore the EXACT port the fork dials — a fresh ephemeral port strands the channel (prototype v4 failure, v6 fix)");
      assert.equal(broker.isListening(), true);
      const r = await talk(broker.port, [hello(broker.token), report({ id: "rb1" })], { expect: 2 });
      assert.match(r.lines[0] ?? "", /"ok":true/, "hello authenticates on the rebound listener");
      await awaitUpstream(upstream, 1);
      assert.equal(upstream.seen.length, 1, "the rebound broker forwards again");
    } finally {
      broker.stop();
      cleanup();
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

test("bind is always 127.0.0.1 ephemeral; stop() releases the listener", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const { broker, cleanup } = await startBroker(mod);
    assert.equal(broker.port > 0, true);
    assert.match(broker.addr, /^192\.168\.5\.2:\d+$/, "the container dial addr is the gateway + the bound ephemeral port");
    broker.stop();
    cleanup();
    let refused = false;
    for (let i = 0; i < 20 && !refused; i++) {
      await sleep(50);
      await new Promise((res) => {
        const s = net.createConnection({ host: "127.0.0.1", port: broker.port });
        s.on("error", (e) => {
          if (e.code === "ECONNREFUSED") refused = true;
          res();
        });
        s.on("connect", () => {
          s.destroy();
          res();
        });
      });
    }
    assert.ok(refused, "after stop() the port must be released");
    rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
});

const RUN_SOURCES = [["tui.mts template", () => readFileSync(TPL_TUI_MTS, "utf8")], ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")]];

const RENDERED_TUI_MTS = (() => {
  const guardDeletes = ["GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY", "GH_TOKEN", "TAILSCALE_AUTHKEY"].map((k) => `delete process.env.${k};`).join("\n");
  const r = spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail\n' +
      'cd "$1"\n' +
      'source bin/lib/render.sh\n' +
      'source bin/lib/seamcontract.sh\n' +
      'tmp="$(mktemp)"\n' +
      'render_template "$tmp" "$2" "MODEL_REF=greenpt/glm-5.3-flash" "THINKING=medium" "IMAGE=sandcastle:run-pi-in-colima" "GUARD_DELETES=$3" $(seam_tui_render_values)\n' +
      'cat "$tmp"; rm -f "$tmp"\n',
      "render", resolve(import.meta.dirname, "..", ".."), TPL_TUI_MTS, guardDeletes,
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(`tui.mts render failed: ${r.stderr}`);
  return r.stdout;
})();

const RUN_GUARANTEED_SOURCES = [["tui.mts template (rendered)", () => RENDERED_TUI_MTS], ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")]];

test("ADR-0002: the delete-guard survives in generated tui.mts (no host-env inheritance)", () => {
  for (const [name, src] of RUN_GUARANTEED_SOURCES) {
    const text = src();
    assert.match(
      text,
      /delete process\.env\.GREENPT_API_KEY;\ndelete process\.env\.KAPITSA_API_KEY;\ndelete process\.env\.TENSORX_API_KEY;\ndelete process\.env\.GH_TOKEN;\ndelete process\.env\.TAILSCALE_AUTHKEY;/,
      `${name}: the ADR-0002 guard must stay (provider keys are the interim muzzle until #334; GH_TOKEN/TAILSCALE_AUTHKEY deletes keep the dist resolveEnv fallback from re-importing ambient host values for declared-empty names — the forwards map supplies the container copy at the options.env layer, which is applied after resolution)
`,
    );
    assert.match(text, /env: \{ \.\.\.passthroughEnv, \.\.\.proxyPlan\.forwarded \},/, `${name}: the planEnv forwards map merges over the passthrough env (#337, #327)`);
    assert.ok(!text.includes("__GUARD_DELETES__"), `${name}: no surviving placeholder may remain`);
  }
  const tpl = readFileSync(TPL_TUI_MTS, "utf8");
  assert.match(tpl, /^__GUARD_DELETES__$/m, "the template must carry the render-time guard placeholder");
  assert.ok(!tpl.includes("delete process.env.GREENPT_API_KEY"), "the template must not hardcode a provider guard");
});

test("ADR-0002 + §3.3: container env gains ONLY the run-scoped channel triple, sourced from the broker object — never host env", () => {
  for (const [name, src] of RUN_SOURCES) {
    const text = src();
    const assignments = [...text.matchAll(/passthroughEnv\.(HERDR_[A-Z_]+) = ([^;]+);/g)].map((m) => m[1]);
    assert.deepEqual(
      assignments.sort(),
      ["HERDR_BROKER_ADDR", "HERDR_BROKER_TOKEN", "HERDR_CHANNEL_MARKER", "HERDR_ENV", "HERDR_FORK_DEBUG", "HERDR_PANE_ID"],
      `${name}: exactly the run-scoped channel vars plus the opt-in fork-debug path are injected`,
    );
    assert.match(text, /passthroughEnv\.HERDR_BROKER_TOKEN = herdrBroker\.token;/, `${name}: token comes from the broker's per-run mint, not process.env`);
    assert.match(text, /passthroughEnv\.HERDR_BROKER_ADDR = herdrBroker\.addr;/, `${name}: addr comes from the bound listener, not process.env`);
    assert.ok(!/process\.env\.HERDR_BROKER_TOKEN/.test(text.replace("socketPath: process.env.HERDR_SOCKET_PATH || \"\",", "")), `${name}: no host HERDR_* value is inherited into the container`);
  }
  const mod = readFileSync(LIVE_MODULE, "utf8");
  assert.ok(!/process\.env/.test(mod), "the broker module must read no env itself — the caller injects everything");
});

test("broker tier wiring: in-process start before the container boots, fail-closed scrape gate, shared teardown", () => {
  for (const [name, src] of RUN_SOURCES) {
    const text = src();
    const brokerStart = text.indexOf("await startHerdrBroker(");
    const interactiveStart = text.indexOf("await interactive(");
    assert.ok(brokerStart >= 0, `${name}: the broker must be started in tui.mts`);
    assert.ok(interactiveStart > brokerStart, `${name}: the broker binds BEFORE the container boots (the channel env is baked for a live listener)`);
    assert.match(text, /const herdrBroker = herdrActive && !attachTarget\n  \? await startHerdrBroker\(/, `${name}: the broker is gated byte-for-byte on the Herdr pane — inert outside one, and on an attach (no container boot, #234)`);
    assert.match(text, /startHerdrLadder\(\{\n    broker: herdrBroker,/, `${name}: the ladder owns the tier selection — the fork is the single broker-tier writer, the fallback runs only when the broker failed (spec §5.2/§5.3)`);
    assert.match(text, /onUpstreamFailure: \(\) => herdrLadder\?\.engageFallback\(\),/, `${name}: engage signal #1 is wired broker→ladder (spec §5.2)`);
    assert.match(text, /herdrLadder\?\.stop\(\);/, `${name}: the ladder shares the TUI teardown and releases BOTH sources (spec §5.5)`);
    assert.match(text, /herdrBroker\?\.stop\(\);/, `${name}: the broker shares the TUI teardown (no daemon, spec §3.1)`);
    assert.match(text, /dialHost: "192\.168\.5\.2",/, `${name}: the container dials colima's pinned user-v2 gateway — no LAN bind, ever`);
    assert.match(text, /herdr-broker\.mjs/, `${name}: tui.mts imports the shipped module`);
  }
});

const FORK_GATE_ROWS = [
  { where: "fork", probe: /HERDR_INTEGRATION_VERSION=9/, why: "the official base version is pinned as the drift marker" },
  { where: "fork", probe: /REPO-OWNED FORK[\s\S]*review gate/, why: "the review-gate header (the diff inventory) must exist" },
  { where: "fork", probe: "ENDPOINT SUBSTITUTION", why: "review-gate header documents the ENDPOINT SUBSTITUTION diff item" },
  { where: "fork", probe: "HELLO AUTH", why: "review-gate header documents the HELLO AUTH diff item" },
  { where: "fork", probe: "SESSION-REF STRIP", why: "review-gate header documents the SESSION-REF STRIP diff item" },
  { where: "fork", probe: "CHANNEL MARKER", why: "review-gate header documents the CHANNEL MARKER diff item" },
  { where: "fork", probe: "DELIVERED MEANS BROKER-ACCEPTED", why: "review-gate header documents the DELIVERED MEANS BROKER-ACCEPTED diff item" },
  { where: "fork", probe: /HERDR_BROKER_ADDR/, why: "diff item 1: gateway address env" },
  { where: "fork", probe: /lastIndexOf\(":"\)/, why: "diff item 1: explicit host:port parse (bare string = unix path)" },
  { where: "fork", probe: /broker\.hello/, why: "diff item 2: hello auth frame" },
  { where: "fork", probe: /HERDR_BROKER_TOKEN/, why: "diff item 2: per-run token" },
  { where: "fork", probe: /writeMarker\("dead"\)/, why: "diff item 4: dead marker on the second consecutive failed dial" },
  { where: "fork", probe: /writeMarker\("ok"\)/, why: "diff item 4: ok marker on the first successful redial" },
  { where: "fork", probe: /500\)\,?/, why: "two-strike dial preserved (first strike)" },
  { where: "fork", probe: /1500/, why: "two-strike dial preserved (second strike)" },
  { where: "fork", probe: /herdr:blocked/, why: "pi event wiring unchanged (blocked consumption)" },
  { where: "fork", probe: /Date\.now\(\) \* 1000/, why: "fork seq scale unchanged (the broker rewrites at forward time)" },
  { where: "fork", probe: /FORK DEBUG LOG/, why: "review-gate header documents the FORK DEBUG LOG diff item" },
  { where: "fork", probe: /process\.env\.HERDR_FORK_DEBUG/, why: "diff item 5: the debug path comes from the opt-in env var" },
  { where: "body", probe: /if \(!debugPath\) return;/, why: "diff item 5: unset HERDR_FORK_DEBUG means debug() never writes — off by default" },
  { where: "body", probe: /token=\$\{brokerToken \? "set" : "UNSET"\}/, why: "the DISABLED line may only reveal token presence (set/UNSET), never its value" },
  { where: "body", probe: /dial\.note = `rejected \(\$\{[^}]*\}\)`/, why: "diff item 6: an error frame fails the dial with the broker's code in the debug line" },
  { where: "body", probe: /"error" in frame/, why: "diff item 6: frames are classified by their error member, not by byte arrival" },
  { where: "body", probe: /setImmediate\(\(\) => settle\(true\)\)/, why: "diff item 6: delivered resolution is deferred so a racing error frame wins (and the paused tier still resolves on the hello ack, §5.4)" },
];

const FORK_GATE_ABSENT_ROWS = [
  { where: "body", probe: /debug\([^)]*\$\{brokerToken\}/, why: "the channel token's VALUE is never logged" },
  { where: "body", probe: "agent_session", why: "fork side of the double strip: no agent_session_* on any frame" },
  { where: "body", probe: "resume_argv", why: "fork side of the double strip: no resume_argv" },
  { where: "body", probe: "report_agent_session", why: "fork side of the double strip: no pane.report_agent_session" },
  { where: "body", probe: "HERDR_SOCKET_PATH", why: "endpoint substitution: the unix-socket endpoint is gone" },
];

test("fork review gate (§8 criterion 4): the diff vs the official extension stays transport-only", () => {
  const fork = readFileSync(FORK, "utf8");
  const body = fork
    .slice(fork.indexOf('\nimport net'))
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  const scope = (where) => (where === "body" ? body : fork);
  const probed = (text, probe) => (typeof probe === "string" ? text.includes(probe) : probe.test(text));
  for (const { where, probe, why } of FORK_GATE_ROWS) {
    assert.ok(probed(scope(where), probe), why);
  }
  for (const { where, probe, why } of FORK_GATE_ABSENT_ROWS) {
    assert.ok(!probed(scope(where), probe), why);
  }
});


async function driveFork(broker, { token, markerPath, debugPath }) {
  const script = `
    import { existsSync, readFileSync } from "node:fs";
    // tsx's ESM-TS interop wraps the module: the factory is .default.default
    const m = await import(${JSON.stringify(pathToFileURL(FORK).href)});
    const fork = m.default?.default ?? m.default;
    if (typeof fork !== "function") throw new Error("fork export shape: " + JSON.stringify(Object.keys(m.default ?? {})));
    const handlers = {};
    const pi = { on: (ev, h) => { (handlers[ev] ??= []).push(h); }, events: { on: () => {} } };
    fork(pi);
    await handlers.session_start[0]({}, { mode: "tui", isIdle: () => false });
    // Settle: the marker appears on the second consecutive failed dial
    // (~2.1s with the fork's two-strike timings); a happy dial resolves in
    // one strike with no marker write. Poll for either, then let both
    // strikes play out before reading the surfaces.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const d = existsSync(${JSON.stringify(debugPath)}) ? readFileSync(${JSON.stringify(debugPath)}, "utf8") : "";
      if (existsSync(${JSON.stringify(markerPath)}) || (d.match(/dial /g) || []).length >= 2) break;
      if (/ dial \\S+ ok$/m.test(d)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 150));
    const debug = existsSync(${JSON.stringify(debugPath)}) ? readFileSync(${JSON.stringify(debugPath)}, "utf8") : "";
    const marker = existsSync(${JSON.stringify(markerPath)}) ? readFileSync(${JSON.stringify(markerPath)}, "utf8") : null;
    console.log(JSON.stringify({ marker, debug }));
    process.exit(0); // cut any lingering dial-socket handles
  `;
  const r = await new Promise((res) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: resolve(import.meta.dirname, "..", ".."),
      env: {
        ...process.env,
        HERDR_ENV: "1",
        HERDR_BROKER_ADDR: `127.0.0.1:${broker.port}`,
        HERDR_BROKER_TOKEN: token,
        HERDR_CHANNEL_MARKER: markerPath,
        HERDR_FORK_DEBUG: debugPath,
        HERDR_PANE_ID: PANE,
      },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => res({ code, out, err }));
  });
  assert.equal(r.code, 0, `fork harness failed (stdout: ${JSON.stringify(r.out)}): ${r.err}`);
  const parsed = JSON.parse(r.out.trim().split("\n").pop());
  assert.ok(parsed && typeof parsed.debug === "string" && ("marker" in parsed), `harness output malformed: ${JSON.stringify(r.out)}`);
  return parsed;
}

test("#115: a rejected dial (unauthorized) resolves as FAILED — retry runs, marker goes dead", { skip: tsxSkip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(BROKER_SRC);
  const { broker, upstream, cleanup } = await startBroker(mod, {});
  const markerPath = join(dir, "channel.marker");
  const debugPath = join(dir, "fork.debug");
  try {
    const out = await driveFork(broker, { token: `${broker.token}-stale`, markerPath, debugPath });
    const dialLines = out.debug.split("\n").filter((l) => l.includes("dial "));
    assert.ok(dialLines.length >= 1, `the fork must log its dials: ${out.debug}`);
    for (const line of dialLines) {
      assert.match(line, /fail \(rejected \(unauthorized\)\)/, `the rejection must fail the dial: ${line}`);
    }
    assert.match(out.marker ?? "", /^dead \d+/, `the second consecutive failure must write the dead marker: ${out.marker}`);
    assert.equal(upstream.seen.length, 0, "the rejected report never reaches herdr");
  } finally {
    cleanup();
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#115: an accepted report still resolves first-try — happy path unchanged", { skip: tsxSkip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(BROKER_SRC);
  const { broker, upstream, cleanup, logLines } = await startBroker(mod, {});
  const markerPath = join(dir, "channel.marker");
  const debugPath = join(dir, "fork.debug");
  try {
    const out = await driveFork(broker, { token: broker.token, markerPath, debugPath });
    const dialLines = out.debug.split("\n").filter((l) => l.includes("dial "));
    assert.equal(dialLines.length, 1, `one strike, first-try (broker log: ${JSON.stringify(logLines)}): ${out.debug}`);
    assert.match(dialLines[0], / ok$/, `the accepted dial resolves ok: ${dialLines[0]}`);
    assert.equal(out.marker, null, "no marker write on an uneventful success (transitions only)");
    assert.equal(upstream.seen.length, 1, "the report reaches herdr");
  } finally {
    cleanup();
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#117: BROKER_LOG resolves module-absolute from a non-root cwd (no stray tree)", () => {
  for (const [name, text] of [["tui.mts template (rendered)", RENDERED_TUI_MTS], ["live tui.mts", readFileSync(LIVE_TUI, "utf8")]]) {
    const decl = text.match(/const BROKER_LOG = ([^;]+);/);
    assert.ok(decl, `${name}: BROKER_LOG declaration found`);
    const mkdirArg = text.match(/mkdirSync\(([^,]+), \{ recursive: true \}\);/);
    assert.ok(mkdirArg, `${name}: the log-dir mkdirSync found`);
    const dir = mkdtempSync(join(tmpdir(), "brokerlog-"));
    const modPath = join(dir, "scaffold", ".sandcastle", "tui.mts");
    const cwd = join(dir, "elsewhere");
    mkdirSync(dirname(modPath), { recursive: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(modPath, text);
    const script = `
      import { dirname, join } from "node:path";
      import { fileURLToPath } from "node:url";
      const modUrl = ${JSON.stringify(pathToFileURL(modPath).href)};
      const resolveExpr = (raw) => {
        const expr = raw.split("import.meta.url").join("MODURL");
        return new Function("dirname", "join", "fileURLToPath", "MODURL", '"use strict"; return (' + expr + ");")(
          dirname, join, fileURLToPath, modUrl,
        );
      };
      console.log(JSON.stringify({
        brokerLog: resolveExpr(${JSON.stringify(decl[1])}),
        mkdirTarget: resolveExpr(${JSON.stringify(mkdirArg[1])}.split("BROKER_LOG").join(${JSON.stringify(decl[1])})),
      }));
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", cwd });
    assert.equal(r.status, 0, `harness failed: ${r.stderr}`);
    const out = JSON.parse(r.stdout.trim());
    const logsDir = join(dirname(modPath), "logs");
    assert.ok(
      out.brokerLog === join(logsDir, "herdr-broker.log"),
      `${name}: the audit log must resolve module-absolute (${logsDir}/herdr-broker.log) — got ${JSON.stringify(out.brokerLog)}`,
    );
    assert.ok(!out.brokerLog.startsWith(cwd), `${name}: never a cwd-relative stray — got ${out.brokerLog}`);
    assert.equal(out.mkdirTarget, logsDir, `${name}: the mkdir target is the log's directory beside the module`);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#118: an unparseable hello logs its rejection and relays an error frame before the destroy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(BROKER_SRC);
  const { broker, upstream, logLines, cleanup } = await startBroker(mod, {});
  try {
    const garbageLog = await new Promise((res) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
      const lines = [];
      let buf = "";
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try {
          sock.destroy();
        } catch {
        }
        res(lines);
      };
      const timer = setTimeout(finish, 2000);
      timer.unref?.();
      sock.on("connect", () => sock.write("not json at all — just garbage\n"));
      sock.on("data", (d) => {
        buf += d.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
        if (lines.length >= 1) finish();
      });
      sock.on("close", () => finish());
      sock.on("error", () => {});
    });
    assert.equal(garbageLog.length, 1, "exactly one error frame — the refusal reaches the caller, never silence (#420)");
    assert.match(garbageLog[0] ?? "", /"id":"\?"/, "unparseable input carries no id — the frame answers with the placeholder id");
    assert.match(garbageLog[0] ?? "", /"code":"invalid"/, "an unparseable line relays the invalid code");
    assert.equal(upstream.seen.length, 0, "nothing may be forwarded without auth");
    assert.ok(
      logLines.some((l) => l.includes("REJECTED unparseable hello")),
      `the unparseable hello must produce a rejection log line like every other class (got: ${JSON.stringify(logLines)})`,
    );
    await talk(broker.port, [hello("f".repeat(64)), report()]);
    assert.ok(logLines.some((l) => l.includes("REJECTED connection (bad token)")), "bad-token logging unchanged");
    const rogue = await talk(broker.port, [report()]);
    assert.match(rogue.lines[0] ?? "", /unauthorized/, "rogue greeting still gets the unauthorized frame (logged as bad token above)");
  } finally {
    cleanup();
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#530: an unparseable request frame after auth logs its own rejection class, answers invalid and closes the connection", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(BROKER_SRC);
  const { broker, upstream, logLines, cleanup } = await startBroker(mod, {});
  try {
    const outcome = await new Promise((res) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
      const lines = [];
      let buf = "";
      sock.on("connect", () => {
        sock.write(`${JSON.stringify(hello(broker.token))}\n`);
        sock.write("not json at all — just garbage\n");
      });
      sock.on("data", (d) => {
        buf += d.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      sock.on("close", () => res({ lines }));
      sock.on("error", () => {});
    });
    assert.equal(outcome.lines.length, 2, "hello ack, then the refusal frame — the server closed the socket after it");
    assert.match(outcome.lines[0] ?? "", /"ok":true/, "the authenticated hello still acks");
    assert.match(outcome.lines[1] ?? "", /"id":"\?"/, "unparseable input carries no id — the frame answers with the placeholder id");
    assert.match(outcome.lines[1] ?? "", /"code":"invalid"/);
    assert.match(outcome.lines[1] ?? "", /frame is not a JSON line/, "the reason is the request-gate wording, distinct from the hello gate's");
    assert.equal(upstream.seen.length, 0, "garbage never reaches herdr.sock");
    assert.ok(
      logLines.some((l) => l.includes("REJECTED unparseable frame 1 — closing")),
      `the post-auth unparseable frame logs its own class with the request-frame number (got: ${JSON.stringify(logLines)})`,
    );
  } finally {
    cleanup();
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#530: listener onError — a bind failure before the first listening fails closed (no broker handle); after resolution it marks the listener down and a ladder rebind onto a squatted port re-runs it with its close refusal swallowed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const siblings = dirname(BROKER_SRC);
    const { createContext } = await import(pathToFileURL(join(siblings, "herdr-broker-context.mjs")).href);
    const { startListener } = await import(pathToFileURL(join(siblings, "herdr-broker-listen.mjs")).href);
    const wire = (ctx) => {
      for (const slot of ["rejectWith", "rejectAndClose", "handleHello", "handleRequest", "forwardAllowed", "refuseHeld", "reportSessionMeta", "pause", "resume", "onConnection", "watchdogTick"]) {
        ctx[slot] = () => {};
      }
      return ctx;
    };

    const earlyLog = [];
    let resolveEarly;
    const early = new Promise((r) => (resolveEarly = r));
    const earlyCtx = wire(createContext({
      socketPath: join(dir, "early.sock"),
      paneId: PANE,
      log: (line) => earlyLog.push(line),
      containerRemovalPollMs: 0,
    }));
    startListener(earlyCtx, resolveEarly);
    earlyCtx.server.emit("error", Object.assign(new Error("bind refused"), { code: "EMFILE" }));
    assert.equal(await early, undefined, "a bind failure before the first listening resolves no broker handle — fail closed");
    assert.equal(earlyCtx.resolved, false, "no listening event may have landed before the failure");
    assert.ok(
      earlyLog.some((l) => l.includes("FAIL CLOSED: bind 127.0.0.1 failed: EMFILE — broker not started; scrape tier runs from t0 (spec §3.2)")),
      `the pre-resolution failure logs the FAIL CLOSED line with the error code (got: ${JSON.stringify(earlyLog)})`,
    );
    earlyCtx.stop();

    const lateLog = [];
    let resolveLate;
    const late = new Promise((r) => (resolveLate = r));
    const lateCtx = wire(createContext({
      socketPath: join(dir, "late.sock"),
      paneId: PANE,
      log: (line) => lateLog.push(line),
      containerRemovalPollMs: 0,
    }));
    startListener(lateCtx, resolveLate);
    const handle = await late;
    assert.ok(handle, "a healthy bind resolves the broker handle");
    lateCtx.server.emit("error", Object.assign(new Error("port stolen"), { code: "EADDRINUSE" }));
    assert.equal(lateCtx.listening, false, "the handler marks the listener down");
    assert.equal(handle.isListening(), false, "isListening() reflects the marked-down state for the ladder tick");
    assert.ok(
      lateLog.some((l) => l.includes("broker listener ERROR (EADDRINUSE) — marked down; the ladder rebinds the same addr:port (spec §5.4)")),
      `the resolved failure logs the marked-down line (got: ${JSON.stringify(lateLog)})`,
    );

    const squatter = net.createServer();
    await new Promise((r) => squatter.listen(handle.port, "127.0.0.1", r));
    try {
      assert.equal(await lateCtx.rebind(), false, "the ladder's rebind fails while another process holds the addr:port");
      const errors = lateLog.filter((l) => l.includes("broker listener ERROR (EADDRINUSE)"));
      assert.equal(errors.length, 2, `the rebind's EADDRINUSE re-runs the handler, whose server.close() now refuses and is swallowed (got: ${JSON.stringify(lateLog)})`);
    } finally {
      squatter.close();
      lateCtx.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#530: a session poll over an unreadable sessions dir returns null every tick — the leg survives, and a dir created later is observed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const sessionsDir = join(dir, "never-created", ".sandcastle", "pi-sessions");
  const logLines = [];
  const mod = await import(BROKER_SRC);
  const broker = await mod.startHerdrBroker({
    socketPath: join(dir, "herdr.sock"),
    paneId: PANE,
    sessionsDir,
    containerIdPath: join(dir, "sandbox-id"),
    sessionPollMs: 20,
    containerRemovalPollMs: 0,
    log: (line) => logLines.push(line),
  });
  assert.ok(broker, "broker must start with a socket path and a pane id");
  try {
    await sleep(80);
    assert.ok(
      !logLines.some((l) => l.includes("RESUME session observed")),
      `no session may be observed while the dir cannot be read (got: ${JSON.stringify(logLines)})`,
    );
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(join(sessionsDir, "late.jsonl"), "{}\n");
    const deadline = Date.now() + 2000;
    while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
    assert.ok(
      logLines.some((l) => l.includes("RESUME session observed: late.jsonl")),
      `the same leg observes the session the moment the dir exists — the throwing ticks returned null and were swallowed (got: ${JSON.stringify(logLines)})`,
    );
  } finally {
    broker.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fork is never host-synced — the installer cannot clobber the transport diff", () => {
  const installer = readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "init-repo.sh"), "utf8");
  const loose = installer.slice(installer.indexOf("LOOSE_EXTENSIONS=("), installer.indexOf("\n)", installer.indexOf("LOOSE_EXTENSIONS=(")));
  assert.match(installer.slice(installer.indexOf("\n)", installer.indexOf("LOOSE_EXTENSIONS=(")) + 1), /^\)\n/, "sanity: the slice ends at the array's own closing paren (the \\n) boundary), not a paren inside the comment block — a first-')' slice would land mid-comment and inspect nothing");
  assert.ok(!/"herdr-agent-state\.ts"/.test(loose.replace(/#.*$/gm, "")), "the fork must not be listed in LOOSE_EXTENSIONS (host sync would overwrite it)");

  const slice = readFileSync(resolve(import.meta.dirname, "..", "..", "bin", "lib", "interactiveslice.sh"), "utf8");
  assert.match(slice, /cp -f "\$FORK_SRC" "\$FORK_REL"/, "an absent fork is provisioned from the installer's own checkout (#184)");
  assert.match(slice, /no fork to provision/, "a fork-less installer checkout refuses to provision (#184)");
  assert.match(slice, /! grep -q "REPO-OWNED FORK"/, "the installer asserts the fork's review-gate header survived");
  assert.match(slice, /checkout -- \$FORK_REL/, "and names the restore command");
});

const WD_A = "abcdef123456";
const WD_B = "1234567890ab";
const WD_C = "fedcba987654";
const WD_EXISTS = { code: 0, stderr: "" };
const WD_DAEMON_DOWN = {
  code: 1,
  stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
};
const wdRemoved = (id) => ({ code: 1, stderr: `Error: No such object: ${id}` });

function fakeInspect(respond) {
  const calls = [];
  const fn = async (id) => {
    calls.push(id);
    if (typeof respond === "function") return respond(calls.length, id);
    return respond.shift() ?? { code: null, stderr: "probe script exhausted" };
  };
  return { calls, fn };
}

async function waitFor(cond, { timeoutMs = 2000, step = 5 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!cond() && Date.now() < deadline) await sleep(step);
  return cond();
}

function removalFixture(dir, id) {
  const idPath = join(dir, "sandbox-id");
  if (id !== undefined) writeFileSync(idPath, `${id}\n`);
  return idPath;
}

test("classifyInspectOutcome: exit 0 is exists, No-such-object stderr is removed, everything else (daemon down, spawn failure, timeout, junk) is error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    assert.equal(mod.classifyInspectOutcome({ code: 0, stderr: "" }), "exists");
    assert.equal(mod.classifyInspectOutcome({ code: 0, stderr: "junk noise on stderr" }), "exists");
    assert.equal(mod.classifyInspectOutcome({ code: 1, stderr: `Error: No such object: ${WD_A}` }), "removed");
    assert.equal(mod.classifyInspectOutcome(WD_DAEMON_DOWN), "error");
    assert.equal(mod.classifyInspectOutcome({ code: null, stderr: "" }), "error");
    assert.equal(mod.classifyInspectOutcome({ code: 1, stderr: "No such object", timedOut: true }), "error");
    assert.equal(mod.classifyInspectOutcome(undefined), "error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: two consecutive No-such-object inspections stop the broker once, then quiet (timer cleared, no further probes)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect((n, id) => wdRemoved(id));
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => !broker.isListening()), "the second consecutive removal verdict stops the broker");
      assert.equal(fake.calls.length, 2, "exactly two probes fired");
      assert.deepEqual(fake.calls, [WD_A, WD_A]);
      assert.equal(logLines.filter((l) => l.includes("confirmed removed")).length, 1, "one loud stop line");
      await sleep(90);
      assert.equal(fake.calls.length, 2, "no probes after the stop — the watchdog timer is cleared");
      assert.equal(broker.isListening(), false);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: removed then daemon-unreachable stays kept after one strike — only consecutive removals count", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect([wdRemoved(WD_A), WD_DAEMON_DOWN, wdRemoved(WD_A), wdRemoved(WD_A)]);
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 2));
      assert.equal(broker.isListening(), true, "removed + ambiguous error = kept (the strike must be consecutive)");
      assert.ok(await waitFor(() => !broker.isListening()), "the next two consecutive removals stop it");
      assert.equal(fake.calls.length, 4, "the stop lands exactly on the fourth probe");
      assert.ok(logLines.some((l) => l.includes("confirmed removed")));
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: an existing container keeps the broker and the polling alive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 3), `probes continue while the container exists (got ${fake.calls.length})`);
      assert.equal(broker.isListening(), true);
      assert.equal(logLines.filter((l) => l.includes("STOPPED")).length, 0);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: daemon-unreachable keeps the broker (absence of proof is not removal — a stopped container stays resumable)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_DAEMON_DOWN);
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 3), `probing continues through ambiguity (got ${fake.calls.length})`);
      assert.equal(broker.isListening(), true);
      assert.equal(logLines.filter((l) => l.includes("STOPPED")).length, 0);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: the sandbox id file naming a different container stops a confirmed broker (replacement, faster than two strikes)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 1));
      writeFileSync(idPath, `${WD_B}\n`);
      assert.ok(await waitFor(() => !broker.isListening()), "a different id in the file = confirmed replacement → stop");
      assert.ok(fake.calls.every((id) => id === WD_A), "no probe of the new id — the replacement verdict needs none");
      assert.ok(logLines.some((l) => l.includes("confirmed replaced") && l.includes(WD_B)));
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: an unreadable id file keeps probing the captured id", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 1));
      rmSync(idPath);
      assert.ok(await waitFor(() => fake.calls.length >= 3), `probing continues on the captured id (got ${fake.calls.length})`);
      assert.equal(broker.isListening(), true);
      assert.ok(fake.calls.every((id) => id === WD_A), "every probe targets the captured id");
      assert.equal(logLines.filter((l) => l.includes("STOPPED")).length, 0);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: containerRemovalPollMs 0 disables the poll — zero probes with a valid id on file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 0,
      inspectContainer: fake.fn,
    });
    try {
      await sleep(120);
      assert.equal(fake.calls.length, 0, "the disabled watchdog never probes");
      assert.equal(broker.isListening(), true);
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: no valid container id — missing file, junk file, or no path configured — never arms a probe", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const fake = fakeInspect(() => WD_EXISTS);
    const { broker, cleanup } = await startBroker(mod, {
      containerIdPath: join(dir, "absent-sandbox-id"),
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      await sleep(100);
      assert.equal(fake.calls.length, 0, "a missing id file spawns nothing");
      assert.equal(broker.isListening(), true);
      writeFileSync(join(dir, "absent-sandbox-id"), "not-a-container-id\n");
      await sleep(100);
      assert.equal(fake.calls.length, 0, "a junk id file spawns nothing");
    } finally {
      broker.stop();
      cleanup();
    }
    const fake2 = fakeInspect(() => WD_EXISTS);
    const { broker: broker2, logLines: logLines2, cleanup: cleanup2 } = await startBroker(mod, {
      containerRemovalPollMs: 20,
      inspectContainer: fake2.fn,
    });
    try {
      await sleep(100);
      assert.equal(fake2.calls.length, 0, "no containerIdPath configured spawns nothing");
      assert.equal(broker2.isListening(), true);
      assert.ok(logLines2.some((l) => l.includes("WATCHDOG OFF")), "the disarm is loud, never silent (#420)");
    } finally {
      broker2.stop();
      cleanup2();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: a stale capture re-captures when the id file moves before any confirmation — the current session's own id arriving never stops a fresh broker; after confirmation a change is a replacement", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(BROKER_SRC);
    const idPath = removalFixture(dir, WD_A);
    const fake = fakeInspect((n, id) => (id === WD_A ? wdRemoved(id) : WD_EXISTS));
    const { broker, logLines, cleanup } = await startBroker(mod, {
      containerIdPath: idPath,
      containerRemovalPollMs: 20,
      inspectContainer: fake.fn,
    });
    try {
      assert.ok(await waitFor(() => fake.calls.length >= 1), "first tick probes the stale id (removed — never confirmed)");
      writeFileSync(idPath, `${WD_B}\n`);
      assert.ok(await waitFor(() => fake.calls.length >= 2), `probing moved on (got ${JSON.stringify(fake.calls)})`);
      assert.equal(broker.isListening(), true, "stale capture + change = re-capture, never a stop");
      assert.equal(fake.calls[0], WD_A);
      assert.ok(fake.calls.slice(1).every((id) => id === WD_B), "probing moved to the current id");
      writeFileSync(idPath, `${WD_C}\n`);
      assert.ok(await waitFor(() => !broker.isListening()), "after confirmation a change is a replacement → stop");
      assert.ok(logLines.some((l) => l.includes("confirmed replaced") && l.includes(WD_C)));
    } finally {
      broker.stop();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#329 watchdog: the poll timer is unref'd — a bare process holding a started broker with an armed watchdog exits promptly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const modPath = BROKER_SRC;
    const script = `
      const m = await import(${JSON.stringify(pathToFileURL(modPath).href)});
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wd-unref-"));
      fs.writeFileSync(path.join(dir, "sandbox-id"), "${WD_A}\\n");
      await m.startHerdrBroker({
        socketPath: path.join(dir, "herdr.sock"),
        paneId: "pane-wd",
        containerIdPath: path.join(dir, "sandbox-id"),
        containerRemovalPollMs: 20,
        inspectContainer: async () => ({ code: 0, stderr: "" }),
        log: () => {},
      });
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    const exited = await Promise.race([
      new Promise((res) => child.on("close", (code) => res(code))),
      sleep(2500).then(() => null),
    ]);
    if (exited === null) child.kill("SIGKILL");
    assert.notEqual(exited, null, `a ref'd watchdog interval would hang the launcher process (stderr: ${stderr.slice(0, 400)})`);
    assert.equal(exited, 0, `clean exit (stderr: ${stderr.slice(0, 400)})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
