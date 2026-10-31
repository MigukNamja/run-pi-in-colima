// Seam: the narrow broker of the secure two-way Herdr channel (spec
// docs/specs/secure-herdr-channel.md §3, build ticket #65). The broker ships
// as .sandcastle/herdr-broker.mjs — written by bin/init-repo.sh as a sibling
// of the generated tui.mts, which imports it — so this suite drives the REAL
// shipped bytes: the template is extracted to a temp dir and dynamically
// imported (plain .mjs, zero deps), and the live server is exercised over
// real loopback sockets with a fake herdr.sock upstream.
//
// Spec bites asserted here (ticket #65 acceptance, offline half):
//   - sanitizer: forced rewrite of pane_id / source / agent / seq; double
//     strip (agent_session_id / agent_session_path / resume_argv vanish on
//     the broker side, fork side is the fork's own diff); state-enum
//     validation (report frames require a state from the enum);
//   - allowlist: only pane.report_agent + pane.release_agent; everything
//     else gets method_not_allowed and the connection stays usable;
//   - auth: per-connection hello, constant-time compare, unauthorized +
//     close on mismatch; rogue greetings (non-hello first frame) rejected;
//   - seq rewrite AT FORWARD TIME on a monotonic Date.now() stream (the
//     fork's Date.now()*1000 seqs must never reach herdr — GT rule 3);
//   - caps: per-connection frame cap + concurrent-connection cap;
//   - fail-closed: no socket path / no pane id / bind failure → broker
//     resolves undefined, never widens the bind (listener is always
//     127.0.0.1 ephemeral);
//   - ADR-0002 posture: the delete-guard stays in generated tui.mts; the
//     container env gains ONLY the run-scoped channel triple, sourced from
//     the broker object (never from host-env inheritance); the token is
//     minted per run from crypto.randomBytes;
//   - fork review gate (§8 criterion 4): the repo-owned fork's diff vs the
//     official extension stays transport-only — pinned structurally.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tsxSkipOption } from "./lib/tsx-runtime.mjs";

// #191: only the two #115 tests drive the REAL fork bytes through a tsx
// child — when the tsx/esbuild runtime can't run in this environment those
// tests SKIP with a named reason instead of failing as assertion noise
// (every other test here is in-process or tsx-free). Computed once per
// process by the shared probe.
const tsxSkip = tsxSkipOption();

const TPL = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "herdr-broker.mjs.tpl");
const LIVE_MODULE = resolve(import.meta.dirname, "..", ".sandcastle", "herdr-broker.mjs");
const TPL_TUI_MTS = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "tui.mts.tpl");
const LIVE_TUI = resolve(import.meta.dirname, "..", ".sandcastle", "tui.mts");
const FORK = resolve(import.meta.dirname, "..", ".sandcastle", ".pi", "extensions", "herdr-agent-state.ts");

const PANE = "pane-test";
const SOURCE = "custom:pi-colima";
const AGENT = "pi";

// The module's template (single source of truth), written to a temp dir for
// dynamic import — same pattern as test/herdrworking.test.mjs.
function shippedModule(dir) {
  const p = join(dir, "herdr-broker.mjs");
  writeFileSync(p, readFileSync(TPL, "utf8"));
  return p;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Fake herdr.sock upstream: captures the first line of every connection and
// answers with a herdr-shaped ack line.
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

// Broker client: writes frames, collects response lines until close/timeout.
function talk(port, frames, { timeoutMs = 1500 } = {}) {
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
        /* already gone */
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
    });
    sock.on("close", () => finish());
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
// `id` in the override hoists to the frame; everything else lands in params
// (the sanitizer only ever sees params — matching the broker's internal call).
const report = (over = {}) => {
  const { id, ...params } = over;
  return {
    id: id ?? "r1",
    method: "pane.report_agent",
    params: { pane_id: "FORGED", source: "rogue", agent: "evil", state: "working", seq: 1, ...params },
  };
};
// Forwards are in flight when the client socket closes (the cap destroys the
// connection while earlier upstream round trips are still landing) — wait
// until the expected number of frames has been observed upstream.
const awaitUpstream = async (upstream, n) => {
  const deadline = Date.now() + 2000;
  while (upstream.seen.length < n && Date.now() < deadline) await sleep(25);
};

test("shipped module exists live, byte-identical to the installer template", () => {
  assert.equal(readFileSync(LIVE_MODULE, "utf8"), readFileSync(TPL, "utf8"), "live .sandcastle/herdr-broker.mjs must stay byte-identical to the template");
});

test("token: 256 random bits per call, never reused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(shippedModule(dir));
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
    const mod = await import(shippedModule(dir));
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
    const mod = await import(shippedModule(dir));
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
    const mod = await import(shippedModule(dir));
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
    const mod = await import(shippedModule(dir));
    const ctx = { paneId: PANE, source: SOURCE, agent: AGENT, nextSeq: () => 1, requireState: true };
    for (const state of ["idle", "working", "blocked", "unknown"]) {
      const r = mod.sanitizeReport(report({ state }).params, ctx);
      assert.ok(r.ok, `state ${state} must pass the enum`);
    }
    const bad = mod.sanitizeReport(report({ state: "evil" }).params, ctx);
    assert.equal(bad.ok, false, "junk state must be refused");
    const missing = mod.sanitizeReport({ pane_id: PANE, source: SOURCE, agent: AGENT, seq: 1 }, ctx);
    assert.equal(missing.ok, false, "report frame without state must be refused");
    // release frames carry no state and must not be forced to have one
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
    const mod = await import(shippedModule(dir));
    assert.deepEqual([...mod.ALLOWED_METHODS].sort(), ["pane.release_agent", "pane.report_agent"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fail-closed: missing socket path or pane id → no broker, nothing listening", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(shippedModule(dir));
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
    const mod = await import(shippedModule(dir));
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      const r = await talk(broker.port, [
        hello(broker.token),
        report({
          agent_session_path: "/host/repo/.sandcastle/pi-sessions/x.jsonl",
          resume_argv: ["docker", "exec", "-it"],
        }),
      ]);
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
    const mod = await import(shippedModule(dir));
    // The prefix precondition (§4.4) needs the scaffold's two tail segments.
    const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, {
      sessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
    });
    writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
    writeFileSync(join(sessionsDir, "s1.jsonl"), "{}\n");
    try {
      // Forward lines: the accepted state report installs pane authority,
      // which un-gates the restore leg's session report — both audited by
      // the same choke point.
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })]);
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

      // Rejection lines: kind + method on each.
      await talk(broker.port, [hello(broker.token), { id: "m1", method: "pane.clear_agent_authority", params: {} }]);
      await talk(broker.port, [hello(broker.token), report({ id: "bs", state: "evil" })]);
      assert.ok(logLines.some((l) => l.includes("REJECTED pane.clear_agent_authority (disallowed)")), "disallowed-method rejection audited");
      assert.ok(logLines.some((l) => l.includes('REJECTED pane.report_agent (invalid: bad state "evil")')), "bad-state rejection audited");

      // Held frames are audited too (the paused tier holds, never forwards).
      broker.pause();
      await talk(broker.port, [hello(broker.token), report({ id: "h1", state: "idle", seq: Date.now() * 1000 })], { timeoutMs: 600 });
      assert.ok(logLines.some((l) => l.startsWith("HELD pane.report_agent ")), "held frames are audited");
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
    const mod = await import(shippedModule(dir));
    const { broker, upstream, cleanup } = await startBroker(mod);
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a" }), report({ id: "b" })]);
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
    const mod = await import(shippedModule(dir));
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      // wrong token: rejected and destroyed
      const wrong = await talk(broker.port, [hello("f".repeat(64)), report()]);
      assert.match(wrong.lines[0] ?? "", /unauthorized/, "bad token must get an unauthorized error frame");
      assert.equal(upstream.seen.length, 0, "nothing may be forwarded without auth");
      assert.ok(logLines.some((l) => l.includes("REJECTED connection (bad token)")));

      // rogue greeting (first frame is not a hello): same treatment
      const rogue = await talk(broker.port, [report()]);
      assert.match(rogue.lines[0] ?? "", /unauthorized/, "non-hello first frame is a rogue client");
      assert.equal(upstream.seen.length, 0);

      // disallowed method: error frame, but the SAME connection stays usable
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
      await sleep(80);
      send({ id: "m1", method: "pane.clear_agent_authority", params: {} });
      await sleep(80);
      send(report({ id: "r9" }));
      await sleep(120);
      sock.destroy();
      assert.match(lines[0] ?? "", /"ok":true/, "hello ack");
      assert.match(lines[1] ?? "", /method_not_allowed/, "disallowed method rejected");
      assert.match(lines[2] ?? "", /"id":"r9"/, "the connection must survive a rejected frame");
      assert.equal(upstream.seen.length, 1, "only the allowed frame was forwarded");
      assert.ok(logLines.some((l) => l.includes("disallowed")));

      // bad state + missing state on a report: invalid errors, nothing forwarded
      const bad = await talk(broker.port, [hello(broker.token), report({ id: "bs", state: "evil" })]);
      assert.match(bad.lines[1] ?? "", /"code":"invalid"/);
      const missing = await talk(broker.port, [
        hello(broker.token),
        { id: "ms", method: "pane.report_agent", params: { pane_id: PANE, source: SOURCE, agent: AGENT, seq: 1 } },
      ]);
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
    const mod = await import(shippedModule(dir));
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

test("concurrent-connection cap: the overflow socket is refused outright, the cap frees on close", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(shippedModule(dir));
    const { broker, cleanup } = await startBroker(mod, { maxConnections: 2 });
    const sockets = [];
    try {
      const open = (n) =>
        new Promise((res) => {
          const s = net.createConnection({ host: "127.0.0.1", port: broker.port }, () => res(s));
          s.on("error", () => {});
        });
      for (let i = 0; i < 3; i++) sockets.push(await open(i));
      await sleep(120);
      const closed = sockets.filter((s) => s.destroyed || s.readyState !== "open");
      assert.ok(closed.length >= 1, "the overflow connection must be destroyed");
      // free a slot, THEN probe that the cap admitted a replacement
      sockets[0].destroy();
      await sleep(80);
      const freed = await open(9);
      await sleep(80);
      assert.equal(freed.readyState, "open", "closing the overflow frees a slot");
      freed.destroy();
    } finally {
      for (const s of sockets) {
        try {
          s.destroy();
        } catch {
          /* already gone */
        }
      }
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
    const mod = await import(shippedModule(dir));
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "does-not-exist.sock"), // unreachable upstream
      paneId: PANE,
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    try {
      const r = await talk(broker.port, [hello(broker.token), report({ id: "u1" })]);
      assert.match(r.lines[1] ?? "", /upstream_failed/, "error frame relayed to the client");
      assert.ok(logLines.some((l) => l.includes("upstream dial FAILED")), "upstream failure logged (engage signal #1 lives with the ladder, #67)");
      const again = await talk(broker.port, [hello(broker.token), report({ id: "u2" })]);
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

// ---------------------------------------------------------------------------
// Tier controls (spec §5, build ticket #67) — the degraded-mode ladder's
// writer controls on the broker surface. The ladder itself (tier state
// machine, engage signals, handover ordering, recovery gate) is unit-tested
// offline by test/herdrladder.test.mjs against a fake broker; here the REAL
// broker proves its half of the contract.
// ---------------------------------------------------------------------------

test("tier controls: pause holds allowed frames (hello still authenticates — the fork's redial must succeed), resume forwards the LATEST held frame with a fresh seq", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(shippedModule(dir));
    const { broker, upstream, logLines, cleanup } = await startBroker(mod);
    try {
      broker.pause();
      broker.pause(); // idempotent
      // While paused the handshake stays live and the report is HELD, not
      // forwarded — and gets no relay (the fork resolves on the hello ack).
      const r1 = await talk(broker.port, [hello(broker.token), report({ id: "p1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 600 });
      assert.equal(upstream.seen.length, 0, "held frames must not reach herdr.sock (the fallback tier is the single writer, §5.3)");
      assert.equal(r1.lines.length, 1, "only the hello ack is relayed — the held frame waits");
      assert.ok(logLines.some((l) => l.includes("HELD pane.report_agent")), "the hold is loud in the log");
      // Latest-wins: a second held state replaces the first (the per-pane
      // agent slot replaces wholesale — an older held state is stale noise).
      await talk(broker.port, [hello(broker.token), report({ id: "p2", state: "blocked", seq: Date.now() * 1000 })], { timeoutMs: 600 });
      assert.equal(upstream.seen.length, 0);
      broker.resume();
      broker.resume(); // idempotent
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

test("tier controls: pause drops the restore leg's authority — after resume the metadata re-reports only after the next ACCEPTED state report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  try {
    const mod = await import(shippedModule(dir));
    // The prefix precondition (§4.4) needs the scaffold's two tail segments.
    const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
    mkdirSync(sessionsDir, { recursive: true });
    const { broker, upstream, logLines, cleanup } = await startBroker(mod, {
      sessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
    });
    writeFileSync(join(dir, "sandbox-id"), "abcdef123456\n");
    writeFileSync(join(sessionsDir, "first.jsonl"), "{}\n");
    const metaFrames = () => upstream.seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })]);
      await awaitUpstream(upstream, 2); // state report + session metadata
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      broker.pause();
      // While paused the restore leg stays off even as newer sessions appear.
      writeFileSync(join(sessionsDir, "second.jsonl"), "{}\n");
      await sleep(120);
      assert.equal(metaFrames().length, 1, "while paused the restore leg stays off (the engage release dropped the resume command, §5.2/§5.3)");
      broker.resume();
      // Resume alone must NOT re-report: authority re-gates on the next
      // ACCEPTED state report (§5.3 — the fork re-earns the pane).
      await sleep(120);
      assert.equal(metaFrames().length, 1, "resume alone must not re-report metadata — re-gated on pane authority");
      // The next accepted state report re-arms the leg with the newest session.
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })]);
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

// Mid-flight window for the #183 tests: an upstream that acks the state
// report immediately but HOLDS the session frame's ack until the test
// releases it — pause() can then land between the metadata forward's send
// and its resolution.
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

// Restore-leg scaffold (same shape as the pause test): prefix-holding session
// dir + sandbox-id file + one observed session.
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
    const mod = await import(shippedModule(dir));
    const { sessionsDir, containerIdPath } = restoreLegFixture(dir);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "herdr.sock"),
      paneId: PANE,
      sessionsDir,
      containerIdPath,
      sessionPollMs: 20,
      log: (line) => logLines.push(line),
    });
    assert.ok(broker, "broker must start with a socket path and a pane id");
    const metaFrames = () => seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      // The poll observes the session file (no report — authority not held yet).
      const deadline = Date.now() + 2000;
      while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
      assert.ok(logLines.some((l) => l.includes("RESUME session observed")), "the poll observed the session file");
      // The accepted state report installs authority → the restore leg fires.
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 400 });
      await awaitUpstream({ seen }, 2); // state report + session metadata
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      // MID-FLIGHT (#183): pause() while the session frame's ack is still held.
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
      // Recovery: resume alone re-reports nothing (authority was dropped).
      broker.resume();
      await sleep(80);
      assert.equal(metaFrames().length, 1, "resume alone must not re-report metadata — re-gated on pane authority");
      // The fork re-earns the pane: the next ACCEPTED state report must
      // re-send the reclaimed tier's resume metadata — the re-latch would
      // have short-circuited this on session === reportedSession (#183).
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { timeoutMs: 400 });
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
    const mod = await import(shippedModule(dir));
    const { sessionsDir, containerIdPath } = restoreLegFixture(dir);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "herdr.sock"),
      paneId: PANE,
      sessionsDir,
      containerIdPath,
      sessionPollMs: 20,
      log: (line) => logLines.push(line),
    });
    assert.ok(broker, "broker must start with a socket path and a pane id");
    const metaFrames = () => seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      const deadline = Date.now() + 2000;
      while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
      assert.ok(logLines.some((l) => l.includes("RESUME session observed")), "the poll observed the session file");
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 400 });
      await awaitUpstream({ seen }, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      // Both tier transitions complete while the ack is in flight: paused is
      // already false again at resolution — only the release generation still
      // carries the pause, so re-checking the flag alone would re-latch and
      // shadow the post-recovery re-report (#183).
      broker.pause();
      broker.resume();
      await sleep(40);
      assert.equal(seen.length, 2, "no forward may fire after the release");
      releaseAck();
      await sleep(60);
      assert.equal(metaFrames().length, 1, "the resolution sends nothing upstream");
      assert.ok(logLines.some((l) => l.includes("latch dropped")), "the late ack is loud even when the tier already recovered (§5.2/§5.3)");
      // The fork re-earns the pane → the reclaimed tier's resume metadata is
      // re-sent for the SAME session (the re-latch would have short-circuited).
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { timeoutMs: 400 });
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
    const mod = await import(shippedModule(dir));
    const { sessionsDir, containerIdPath } = restoreLegFixture(dir);
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "herdr.sock"),
      paneId: PANE,
      sessionsDir,
      containerIdPath,
      sessionPollMs: 20,
      log: (line) => logLines.push(line),
    });
    assert.ok(broker, "broker must start with a socket path and a pane id");
    const metaFrames = () => seen.filter((f) => f.method === "pane.report_agent_session");
    try {
      const deadline = Date.now() + 2000;
      while (!logLines.some((l) => l.includes("RESUME session observed")) && Date.now() < deadline) await sleep(10);
      assert.ok(logLines.some((l) => l.includes("RESUME session observed")), "the poll observed the session file");
      await talk(broker.port, [hello(broker.token), report({ id: "a1", state: "working", seq: Date.now() * 1000 })], { timeoutMs: 400 });
      await awaitUpstream({ seen }, 2);
      assert.equal(metaFrames().length, 1, "the accepted state report installed authority → metadata forwarded");
      // The sharpest window: pause + resume + a full re-earning state report
      // round-trip complete while the first ack is still in flight. The
      // re-earn restores paneHeld and paused reads false — only the release
      // generation still says the resume command was dropped mid-flight.
      broker.pause();
      broker.resume();
      await talk(broker.port, [hello(broker.token), report({ id: "a2", state: "idle", seq: Date.now() * 1000 })], { timeoutMs: 400 });
      await awaitUpstream({ seen }, 3); // a1-state, session meta, a2-state
      assert.equal(metaFrames().length, 1, "the re-earn's own metadata flush is metaInFlight-gated — no second forward yet");
      releaseAck();
      await sleep(80);
      assert.ok(logLines.some((l) => l.includes("latch dropped")), "the late ack is loud even after a full in-window re-earn (§5.2/§5.3)");
      // No further state report arrives — the session poll alone re-reports
      // the reclaimed tier's resume metadata (reportedSession stayed null).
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
    const mod = await import(shippedModule(dir));
    const failures = [];
    const logLines = [];
    const broker = await mod.startHerdrBroker({
      socketPath: join(dir, "does-not-exist.sock"), // unreachable upstream
      paneId: PANE,
      onUpstreamFailure: (code) => failures.push(code),
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    try {
      await talk(broker.port, [hello(broker.token), report({ id: "f1" })], { timeoutMs: 800 });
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
    const mod = await import(shippedModule(dir));
    const { broker, upstream, cleanup } = await startBroker(mod);
    try {
      assert.equal(broker.isListening(), true, "listening right after start");
      assert.equal(await broker.rebind(), true, "rebind while listening is a no-op");
      const baked = broker.port; // what the fork dials (baked as HERDR_BROKER_ADDR)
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
      // The rebound listener serves again: full hello/report/ack round trip.
      const r = await talk(broker.port, [hello(broker.token), report({ id: "rb1" })]);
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
    const mod = await import(shippedModule(dir));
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

// ---------------------------------------------------------------------------
// ADR-0002 posture (structural) + generated-file wiring. The runner is the
// generated tui.mts — both the template (what the installer ships) and the
// live provisioned copy (this repo, self-hosting proof).
// ---------------------------------------------------------------------------
const RUN_SOURCES = [["tui.mts template", () => readFileSync(TPL_TUI_MTS, "utf8")], ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")]];

// The template ships the guard as a render-time placeholder; its GUARANTEE
// is what the render produces (the installer renders with the parse owner's
// names). This offline render uses the same frozen values as the installer
// would for this repo (#91).
const RENDERED_TUI_MTS = (() => {
  const guardDeletes = ["GREENPT_API_KEY", "KAPITSA_API_KEY", "TENSORX_API_KEY", "GH_TOKEN"].map((k) => `delete process.env.${k};`).join("\n");
  const r = spawnSync(
    "bash",
    [
      "-c",
      'set -euo pipefail\n' +
      'cd "$1"\n' +
      'source bin/lib/render.sh\n' +
      'tmp="$(mktemp)"\n' +
      'render_template "$tmp" "$2" "MODEL_REF=greenpt/glm-5.3-flash" "THINKING=medium" "IMAGE=sandcastle:run-pi-in-colima" "GUARD_DELETES=$3"\n' +
      'cat "$tmp"; rm -f "$tmp"\n',
      "render", resolve(import.meta.dirname, ".."), TPL_TUI_MTS, guardDeletes,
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
    // #91: the guard is a render-time placeholder — one delete per copied
    // provider's key (this repo: greenpt + kapitsa + tensorx) + GH_TOKEN,
    // byte-for-byte.
    assert.match(
      text,
      /delete process\.env\.GREENPT_API_KEY;\ndelete process\.env\.KAPITSA_API_KEY;\ndelete process\.env\.TENSORX_API_KEY;\ndelete process\.env\.GH_TOKEN;/,
      `${name}: the ADR-0002 guard must stay (rendered from the parse owner's names)`,
    );
    assert.ok(!text.includes("__GUARD_DELETES__"), `${name}: no surviving placeholder may remain`);
  }
  // The raw template carries the placeholder itself — the guard must not be
  // hardcoded back into it (that would freeze the provider set again).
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
    assert.match(text, /onUpstreamFailure: \(\) => herdrLadder\?\.upstreamFailed\(\),/, `${name}: engage signal #1 is wired broker→ladder (spec §5.2)`);
    assert.match(text, /herdrLadder\?\.stop\(\);/, `${name}: the ladder shares the TUI teardown and releases BOTH sources (spec §5.5)`);
    assert.match(text, /herdrBroker\?\.stop\(\);/, `${name}: the broker shares the TUI teardown (no daemon, spec §3.1)`);
    assert.match(text, /dialHost: "192\.168\.5\.2",/, `${name}: the container dials colima's pinned user-v2 gateway — no LAN bind, ever`);
    assert.match(text, /herdr-broker\.mjs/, `${name}: tui.mts imports the shipped module`);
  }
});

test("fork review gate (§8 criterion 4): the diff vs the official extension stays transport-only", () => {
  const fork = readFileSync(FORK, "utf8");
  // the artifact: a review-gate header pinning the base version + the diff items
  assert.match(fork, /HERDR_INTEGRATION_VERSION=9/, "the official base version is pinned as the drift marker");
  assert.match(fork, /REPO-OWNED FORK[\s\S]*review gate/, "the review-gate header (the diff inventory) must exist");
  for (const item of ["ENDPOINT SUBSTITUTION", "HELLO AUTH", "SESSION-REF STRIP", "CHANNEL MARKER", "DELIVERED MEANS BROKER-ACCEPTED"]) {
    assert.ok(fork.includes(item), `review-gate header documents the ${item} diff item`);
  }
  // Forbidden names are checked against CODE lines only — comments legitimately
  // discuss them (the header inventories the diff; doc comments explain it).
  const body = fork
    .slice(fork.indexOf('\nimport net'))
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  // the four allowed transport changes, and nothing else:
  assert.match(fork, /HERDR_BROKER_ADDR/, "diff item 1: gateway address env");
  assert.match(fork, /lastIndexOf\(":"\)/, "diff item 1: explicit host:port parse (bare string = unix path)");
  assert.match(fork, /broker\.hello/, "diff item 2: hello auth frame");
  assert.match(fork, /HERDR_BROKER_TOKEN/, "diff item 2: per-run token");
  assert.match(fork, /writeMarker\("dead"\)/, "diff item 4: dead marker on the second consecutive failed dial");
  assert.match(fork, /writeMarker\("ok"\)/, "diff item 4: ok marker on the first successful redial");
  assert.match(fork, /500\)\,?/, "two-strike dial preserved (first strike)");
  assert.match(fork, /1500/, "two-strike dial preserved (second strike)");
  assert.match(fork, /herdr:blocked/, "pi event wiring unchanged (blocked consumption)");
  assert.match(fork, /Date\.now\(\) \* 1000/, "fork seq scale unchanged (the broker rewrites at forward time)");
  // diff item 5 (spec §7, #68): the opt-in debug log — off by default, and
  // the channel token's value is never logged.
  assert.match(fork, /FORK DEBUG LOG/, "review-gate header documents the FORK DEBUG LOG diff item");
  assert.match(fork, /process\.env\.HERDR_FORK_DEBUG/, "diff item 5: the debug path comes from the opt-in env var");
  assert.match(body, /if \(!debugPath\) return;/, "diff item 5: unset HERDR_FORK_DEBUG means debug() never writes — off by default");
  assert.ok(!/debug\([^)]*\$\{brokerToken\}/.test(body), "the channel token's VALUE is never logged");
  assert.match(body, /token=\$\{brokerToken \? "set" : "UNSET"\}/, "the DISABLED line may only reveal token presence (set/UNSET), never its value");
  // diff item 6 (#115): the dial classifies frames — an error frame fails
  // the dial (retry + dead marker engage); acks resolve delivered only
  // after the chunk is drained.
  assert.match(body, /dialNote = `rejected \(\$\{[^}]*\}\)`/, "diff item 6: an error frame fails the dial with the broker's code in the debug line");
  assert.match(body, /"error" in frame/, "diff item 6: frames are classified by their error member, not by byte arrival");
  assert.match(body, /setImmediate\(\(\) => finish\(true\)\)/, "diff item 6: delivered resolution is deferred so a racing error frame wins (and the paused tier still resolves on the hello ack, §5.4)");
  // and the boundaries: no session/resume metadata anywhere, no unix-socket endpoint left
  assert.ok(!body.includes("agent_session"), "fork side of the double strip: no agent_session_* on any frame");
  assert.ok(!body.includes("resume_argv"), "fork side of the double strip: no resume_argv");
  assert.ok(!body.includes("report_agent_session"), "fork side of the double strip: no pane.report_agent_session");
  assert.ok(!body.includes("HERDR_SOCKET_PATH"), "endpoint substitution: the unix-socket endpoint is gone");
});

// --- #115: "delivered" means broker-accepted — a rejection fails the dial ---
//
// The fork's dial resolved on ANY byte back from the broker, so an
// unauthorized hello (stale token) or a method_not_allowed error frame
// counted as a healthy channel: the send "succeeded", a later marker ok
// flip was possible, and the lifecycle report was silently dropped while
// the health surface and the ladder believed the authoritative tier fine.
// Executed, not grepped: a subprocess imports the REAL fork bytes (tsx)
// and drives one lifecycle report against the live broker; the fork's own
// opt-in debug log (one line per dial) and the channel marker are the
// verdict. Retry/dead semantics (two-strike, marker after the second
// consecutive failure) are the fork's existing code — unchanged here.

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
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const d = existsSync(${JSON.stringify(debugPath)}) ? readFileSync(${JSON.stringify(debugPath)}, "utf8") : "";
      if (existsSync(${JSON.stringify(markerPath)}) || (d.match(/dial /g) || []).length >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 400));
    const debug = existsSync(${JSON.stringify(debugPath)}) ? readFileSync(${JSON.stringify(debugPath)}, "utf8") : "";
    const marker = existsSync(${JSON.stringify(markerPath)}) ? readFileSync(${JSON.stringify(markerPath)}, "utf8") : null;
    console.log(JSON.stringify({ marker, debug }));
    process.exit(0); // cut any lingering dial-socket handles
  `;
  const r = await new Promise((res) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: resolve(import.meta.dirname, ".."),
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
  const mod = await import(shippedModule(dir));
  const { broker, upstream, cleanup } = await startBroker(mod, {}); // broker's token ≠ the fork's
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
  const mod = await import(shippedModule(dir));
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

// --- #117: the broker audit log path is module-absolute like its siblings ---
//
// BROKER_LOG was the one remaining cwd-relative path in the module: launched
// directly (not through bin/tui.sh, which cds first) from a non-root cwd, the
// TUI created a stray .sandcastle/logs/ tree under the WRONG cwd and put the
// channel's audit trail there. The channel marker and the sandbox-id file
// were already resolved against the module's own directory
// (join(dirname(fileURLToPath(import.meta.url)), …)) — the audit log must
// resolve the same way. Executed, not grepped: the template's own BROKER_LOG
// and mkdirSync initializer expressions are evaluated (in a subprocess whose
// cwd is a throwaway directory) against a copy of the module placed in a
// fake scaffold — the resolved paths must land beside the module, never
// under the launch cwd.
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

// --- #118: every rejection logs before destroy — including the unparseable
// hello. The audit-trail contract (spec §7) has one line per rejection; the
// unparseable-hello path destroyed silently — the one rejection nobody could
// reconstruct from the log afterwards. Fail-closed behaviour is unchanged:
// the client is still destroyed, with no error frame (garbage gets no
// reply), exactly like the unparseable-report path logs-and-destroys.
test("#118: an unparseable hello logs its rejection before the destroy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrbroker-"));
  const mod = await import(shippedModule(dir));
  const { broker, upstream, logLines, cleanup } = await startBroker(mod, {});
  try {
    // raw non-JSON bytes on the wire (talk() would stringify — the one thing
    // that always parses). A direct socket writes actual garbage.
    const garbageLog = await new Promise((res) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
      const lines = [];
      let buf = "";
      sock.on("connect", () => sock.write("not json at all — just garbage\n"));
      sock.on("data", (d) => {
        buf += d.toString();
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          lines.push(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      });
      sock.on("close", () => res(lines));
      sock.on("error", () => {});
    });
    assert.equal(garbageLog.length, 0, "no error frame for unparseable input (fail-closed unchanged)");
    assert.equal(upstream.seen.length, 0, "nothing may be forwarded without auth");
    assert.ok(
      logLines.some((l) => l.includes("REJECTED unparseable hello")),
      `the unparseable hello must produce a rejection log line like every other class (got: ${JSON.stringify(logLines)})`,
    );
    // no regression: the sibling classes still log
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

test("the fork is never host-synced — the installer cannot clobber the transport diff", () => {
  // Live regression (2026-10-20): herdr's updater wrote stock code to
  // ~/.pi/agent/extensions/herdr-agent-state.ts, the installer's LOOSE_EXTENSIONS
  // loop copied it over the repo's fork, and the built image shipped a client
  // that could never dial the broker. The file still parsed and still loaded —
  // the only symptom was this test suite's review-gate assertion, one install
  // later. Two things keep that from recurring:
  const installer = readFileSync(resolve(import.meta.dirname, "..", "bin", "init-repo.sh"), "utf8");
  const loose = installer.slice(installer.indexOf("LOOSE_EXTENSIONS=("), installer.indexOf(")", installer.indexOf("LOOSE_EXTENSIONS=(")));
  assert.ok(!/"herdr-agent-state\.ts"/.test(loose.replace(/#.*$/gm, "")), "the fork must not be listed in LOOSE_EXTENSIONS (host sync would overwrite it)");

  // the tripwire, extended by #184: the fork is PROVISIONED from the
  // installer's own checkout when the repo has none (a fresh repo baked
  // fork-less — zero state frames, herdr rows stuck idle), a stock copy
  // still dies at install time by name, and a fork-less installer checkout
  // dies with the remedy instead of provisioning silently.
  const slice = readFileSync(resolve(import.meta.dirname, "..", "bin", "lib", "interactiveslice.sh"), "utf8");
  assert.match(slice, /cp -f "\$FORK_SRC" "\$FORK_REL"/, "an absent fork is provisioned from the installer's own checkout (#184)");
  assert.match(slice, /no fork to provision/, "a fork-less installer checkout refuses to provision (#184)");
  assert.match(slice, /! grep -q "REPO-OWNED FORK"/, "the installer asserts the fork's review-gate header survived");
  assert.match(slice, /checkout -- \$FORK_REL/, "and names the restore command");
});
