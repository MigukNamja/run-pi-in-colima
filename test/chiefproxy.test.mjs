import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import net from "node:net";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
  auditLockAcquire,
  auditLockRelease,
  buildUniverseFeed,
  chiefProbe,
  constantTimeEqual,
  errorFrameLine,
  startChiefProxy,
} from "../bin/lib/chief-proxy.mjs";

const TOKEN_A = "a".repeat(64);
const TOKEN_B = "b".repeat(64);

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
  server.unref();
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
      }
    },
  };
}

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

      const r1 = await c.request("m1", "pane.report_agent", {
        pane_id: "chief-crew-scout",
        source: "custom:evil-should-not-survive",
        agent: "pi",
        seq: 1,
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

      const r2 = await c.request("m2", "send_text", { pane_id: "chief-crew-scout", text: "evil" });
      assert.ok(r2.error, "command-class refused");
      assert.equal(r2.error.code, "method_not_allowed");
      const r3 = await c.request("m3", "server.stop", {});
      assert.equal(r3.error?.code, "method_not_allowed", "command-class server.stop refused");
      const r4 = await c.request("m4", "pane.release_agent", { pane_id: "chief-crew-scout", agent: "pi" });
      assert.ok(!r4.error, "release-agent forwards");
      assert.equal(up.frames.filter((f) => f.method === "pane.release_agent").length, 1, "the connection survived the refusals — refusal is per-frame, not per-connection");

      const r5 = await c.request("m5", "totally.unknown", {});
      assert.equal(r5.error?.code, "method_not_allowed");
      const r6 = await c.request("m6", "pane.report_agent", { pane_id: "foreign-agent-pane", agent: "forged", state: "working" });
      assert.equal(r6.error?.code, "invalid", "a pane OUTSIDE the chief-crew namespace can never cross — no forged foreign rows");
      assert.equal(up.frames.filter((f) => f.params?.pane_id === "foreign-agent-pane").length, 0);

      await c.request("m7", "pane.report_metadata", { pane_id: "chief-crew-scout", agent: "pi", metadata: { k: "v" } });
      const m = up.frames.find((f) => f.method === "pane.report_metadata");
      assert.equal(m?.params?.source, "custom:chief-v1");
      await c.request("m8", "pane.report_agent_session", { pane_id: "chief-crew-scout", agent: "pi" });
      assert.ok(up.frames.some((f) => f.method === "pane.report_agent_session"), "the fourth Appendix-A method forwards");

      const lines = auditLines(auditPath);
      const proxyStart = lines.find((l) => l.action_class === "lifecycle.proxy-start");
      assert.ok(proxyStart && proxyStart.decision === "ALLOW" && proxyStart.origin === "self", "§10: the chosen port is recorded in the audit log at startup");
      assert.match(proxyStart.target, /^127\.0\.0\.1:\d+$/, "the bind is loopback, never wide");
      const allows = lines.filter((l) => l.decision === "ALLOW" && l.origin === "spawned-crew");
      assert.equal(allows.length, 5, "one ALLOW for the successful hello, one per forwarded report-class frame");
      for (const a of allows) assert.match(a.action_class, /^(auth:hello|report-class:pane\.)/);
      const denies = lines.filter((l) => l.decision === "DENY");
      assert.equal(denies.filter((d) => d.action_class === "refused:send_text").length, 1, "send_text refusal audited");
      assert.equal(denies.filter((d) => d.action_class === "refused:server.stop").length, 1, "server.stop refusal audited");
      assert.equal(denies.filter((d) => d.action_class === "refused:totally.unknown").length, 1, "unknown-method refusal audited");
      assert.equal(denies.filter((d) => d.action_class === "refused:pane.report_agent" && d.target === "foreign-agent-pane").length, 1, "namespace-guard refusal audited");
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

test("#293: a successful hello is audited auth:hello/ALLOW once per connection — the authenticated connection lives in the durable trail, not the truncated proxy log", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefhello-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const up = await fakeUpstream(dir);
    const proxy = await startChiefProxy({ socketPath: up.path, auditPath, token: TOKEN_A, log: () => {} });
    assert.ok(proxy);
    try {
      const c = feedClient(proxy.port, TOKEN_A);
      await c.connect();

      const second = await c.request("h2", HELLO_METHOD, { token: TOKEN_A });
      assert.equal(second.error?.code, "method_not_allowed", "a follow-up hello on an authed connection is refused, not re-authenticated");

      const hellos = auditLines(auditPath).filter((l) => l.action_class === "auth:hello");
      assert.equal(hellos.length, 1, "exactly one auth:hello per connection, even with a follow-up hello sent");
      const allow = hellos[0];
      assert.equal(allow.decision, "ALLOW");
      assert.equal(allow.actor, "firstmate");
      assert.equal(allow.target, "chief-proxy");
      assert.equal(allow.origin, "spawned-crew", "the ALLOW matches the auth:hello DENY branch's origin — class filters compare like-for-like");
      assert.equal(auditLines(auditPath).filter((l) => l.action_class === "refused:broker.hello" && l.decision === "DENY").length, 1, "the follow-up hello is audited on handleRequest's refusal path");
      assert.deepEqual(chiefAuditVerify(auditPath), { ok: true, reason: "" }, "seq continuity holds with the ALLOW interleaved");

      c.destroy();
    } finally {
      proxy.stop();
    }
    const classes = auditLines(auditPath).map((l) => l.action_class);
    assert.deepEqual(classes, ["lifecycle.proxy-start", "auth:hello", "refused:broker.hello", "lifecycle.proxy-stop"], "the audit window reads start → hello ALLOW → refusal → stop: the #290 evidence gap is closed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chief.feed serves the universe document: census + transcript tails under the §7 caps — no upstream dial for feed pulls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chieffeed-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const up = await fakeUpstream(dir);
    const sessions = join(dir, "pi-sessions");
    mkdirSync(sessions);
    const manyLines = Array.from({ length: 200 }, (_, i) => `${i}:${"x".repeat(200)}`).join("\n") + "\n";
    writeFileSync(join(sessions, "fresh-session.jsonl"), manyLines);
    writeFileSync(join(sessions, "stale-session.jsonl"), "old\n");
    writeFileSync(join(sessions, "notes.txt"), "not a transcript\n");
    writeFileSync(join(sessions, "giant-session.jsonl"), Array.from({ length: 5000 }, (_, i) => `line-${i}`).join("\n"));
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    utimesSync(join(sessions, "stale-session.jsonl"), old, old);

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
    writeFileSync(auditPath, JSON.stringify({ ...last, seq: 1 }) + "\ngarbage{\n");
    assert.match(chiefAuditVerify(auditPath, 20).reason, /unparseable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const CHIEF_PROXY_MJS = fileURLToPath(new URL("../bin/lib/chief-proxy.mjs", import.meta.url));

test("the module executes as a script through a symlinked path — isMain compares realpaths, so a checkout behind /var → /private/var or any symlink still starts the proxy (#366)", () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefproxymain-"));
  try {
    const entry = join(dir, "chief-proxy.mjs");
    symlinkSync(CHIEF_PROXY_MJS, entry);
    const run = spawnSync(process.execPath, [entry], { encoding: "utf8", env: { ...process.env, CHIEF_AUDIT_PATH: "", CHIEF_TOKEN: "" } });
    assert.match(
      `${run.stdout}${run.stderr}`,
      /FAIL CLOSED: chief proxy needs CHIEF_AUDIT_PATH/,
      "a silent zero-byte run means isMain() compared a realpath'd import.meta.url against the raw argv[1]",
    );
    assert.equal(run.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function auditWorkerScript(appends) {
  return `const m = await import(${JSON.stringify(CHIEF_PROXY_MJS)});
const p = process.env.CHIEF_AUDIT_PATH;
for (let i = 0; i < ${appends}; i++) m.chiefAuditAppend(p, { actor: "w" + process.pid, action_class: "test.race", target: "-", decision: "ALLOW", origin: "self" });
`;
}

test("#331: concurrent audit writers (separate processes) mint unique seqs — the audit lock serializes the read-modify-write", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "chiefauditlock-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const workers = [1, 2, 3, 4].map(() =>
      spawnSync(process.execPath, ["--input-type=module", "-e", auditWorkerScript(100)], {
        env: { ...process.env, CHIEF_AUDIT_PATH: auditPath },
        encoding: "utf8",
        timeout: 60000,
      }),
    );
    for (const w of workers) {
      assert.equal(w.status, 0, `audit writer exited clean: ${w.stderr}`);
    }
    const lines = auditLines(auditPath);
    assert.equal(lines.length, 400, "every append landed, from all four processes");
    const seqs = lines.map((l) => l.seq).sort((a, b) => a - b);
    assert.deepEqual(seqs, Array.from({ length: 400 }, (_, i) => i + 1), "seqs are a unique 1..400 permutation — no duplicates, no gaps");
    assert.equal(new Set(lines.map((l) => l.actor)).size, 4, "all four writer processes contributed");
    assert.equal(chiefAuditVerify(auditPath, 400).ok, true, "the interleaved segment verifies");
    assert.ok(!existsSync(`${auditPath}.lock`), "the lock file never outlives an append");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#331: audit lock lifecycle — stale (dead-holder) locks are stolen, live or young-unparseable locks are never destroyed, release cleans up", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "chiefauditsteal-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const dead = spawnSync("true");
    writeFileSync(`${auditPath}.lock`, `${dead.pid}\n`);
    const line = JSON.parse(chiefAuditAppend(auditPath, { actor: "t", action_class: "after.stale", target: "-", decision: "ALLOW", origin: "self" }));
    assert.equal(line.seq, 1, "the dead-holder lock was stolen and the append proceeded");
    assert.ok(!existsSync(`${auditPath}.lock`), "the stolen lock did not outlive the append");

    writeFileSync(`${auditPath}.lock`, "not-a-pid\n");
    assert.equal(auditLockAcquire(auditPath, { waitMs: 200 }), false, "a young unparseable lock is contended, not stale — the waiter backs off");
    assert.equal(readFileSync(`${auditPath}.lock`, "utf8"), "not-a-pid\n", "a waiting reader never destroys a lock it does not own");
    rmSync(`${auditPath}.lock`);

    writeFileSync(`${auditPath}.lock`, `${process.pid}\n`);
    assert.equal(auditLockAcquire(auditPath, { waitMs: 200 }), false, "a live holder blocks the waiter (bounded, then unlocked fallthrough)");
    assert.equal(readFileSync(`${auditPath}.lock`, "utf8"), `${process.pid}\n`, "the live holder's lock survives the waiter");
    rmSync(`${auditPath}.lock`);

    assert.equal(auditLockAcquire(auditPath), true, "a free lock acquires immediately");
    auditLockRelease(auditPath);
    assert.ok(!existsSync(`${auditPath}.lock`), "release removes the lock");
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

test("chiefProbe: a listening-but-silent proxy burns the SLA and fails closed (sla_exceeded), never hangs the heartbeat", async () => {
  const silent = net.createServer(() => {});
  await new Promise((res) => silent.listen(0, "127.0.0.1", res));
  try {
    const r = await chiefProbe({ port: silent.address().port, token: TOKEN_A, slaMs: 300 });
    assert.equal(r.ok, false, "no census answer inside the SLA is a failed probe");
    assert.match(r.error, /sla_exceeded/);
    assert.ok(r.ms >= 250, "the probe waited out the SLA instead of returning instantly");
    assert.ok(r.ms < 5000, "and it is bounded — the heartbeat cannot wedge on a silent proxy");
  } finally {
    silent.close();
    silent.closeAllConnections?.();
  }
});

test("#298: a hung upstream resolves the pending request with the computed upstream_timeout error frame, never silence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefxtimeout-"));
  const auditPath = join(dir, "chief-audit.log");
  const hung = join(dir, "hung.sock");
  const hungServer = net.createServer((client) => {
    client.on("data", () => {});
    client.on("error", () => {});
  });
  await new Promise((res) => hungServer.listen(hung, res));
  try {
    const proxy = await startChiefProxy({ socketPath: hung, auditPath, token: TOKEN_A, upstreamTimeoutMs: 250, log: () => {} });
    assert.ok(proxy);
    try {
      const c = feedClient(proxy.port, TOKEN_A);
      await c.connect();
      const r = await c.request("t1", "pane.report_agent", { pane_id: "chief-crew-scout", agent: "pi", state: "working" });
      assert.equal(r.id, "t1", "the error frame answers the pending request's own id");
      assert.equal(r.error?.code, "upstream_timeout", "the computed upstream_timeout error is relayed, not dropped");
      assert.match(r.error.message, /250ms/, "the message names the enforced reply deadline");
      c.destroy();
    } finally {
      proxy.stop();
    }
  } finally {
    hungServer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#298: a clean upstream end-of-stream resolves the pending request with an upstream_failed error frame, never silence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefxeof-"));
  const auditPath = join(dir, "chief-audit.log");
  const eof = join(dir, "eof.sock");
  const eofServer = net.createServer((client) => {
    client.on("data", () => client.end());
    client.on("error", () => {});
  });
  await new Promise((res) => eofServer.listen(eof, res));
  try {
    const proxy = await startChiefProxy({ socketPath: eof, auditPath, token: TOKEN_A, log: () => {} });
    assert.ok(proxy);
    try {
      const c = feedClient(proxy.port, TOKEN_A);
      await c.connect();
      const r = await c.request("e1", "pane.report_agent", { pane_id: "chief-crew-scout", agent: "pi", state: "working" });
      assert.equal(r.id, "e1");
      assert.equal(r.error?.code, "upstream_failed", "same error class as the dial-failure path");
      assert.match(r.error.message, /closed without a reply/);
      c.destroy();
    } finally {
      proxy.stop();
    }
  } finally {
    eofServer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#298: errorFrameLine is the one error-frame constructor — id passthrough, optional message, one wire line", () => {
  assert.deepEqual(JSON.parse(errorFrameLine("m9", "cap_exceeded")), { id: "m9", error: { code: "cap_exceeded" } });
  assert.deepEqual(JSON.parse(errorFrameLine(undefined, "upstream_timeout", "no reply")), {
    id: "?",
    error: { code: "upstream_timeout", message: "no reply" },
  });
  assert.ok(errorFrameLine("x", "y").endsWith("\n"), "newline-terminated for the NDJSON relay");
});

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("#302: inbound buffer cap — a huge newline-less record is refused pre-auth with the cap named, audited, and nothing reaches herdr.sock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefflood-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const up = await fakeUpstream(dir);
    let logLines = [];
    const proxy = await startChiefProxy({ socketPath: up.path, auditPath, token: TOKEN_A, maxBufferBytes: 64 * 1024, log: (m) => logLines.push(m) });
    assert.ok(proxy);
    try {
      const r = await flood(proxy.port, 512 * 1024);
      assert.equal(up.frames.length, 0, "nothing forwarded — the flood never became a frame");
      const capLine = r.lines.find((l) => l.includes("inbound_overflow"));
      assert.ok(capLine, "the refusal names the inbound buffer cap");
      assert.match(capLine, /inbound buffer exceeds 65536 bytes/, "the message names the enforced cap");
      assert.ok(r.closedByServer, "the over-cap connection is closed by the server");
      assert.ok(logLines.some((l) => l.includes("inbound buffer cap")), "the operator log names the refusal and the cap");
      const deny = auditLines(auditPath).find((l) => l.action_class === "frame:inbound_overflow");
      assert.ok(deny && deny.decision === "DENY" && deny.actor === "unauthenticated", "the over-cap refusal is audited like every other denial");
    } finally {
      proxy.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#302: inbound buffer cap bounds the unconsumed buffer, not total traffic — complete frames consumed as they arrive never trip it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefstream-"));
  const auditPath = join(dir, "chief-audit.log");
  try {
    const up = await fakeUpstream(dir);
    const proxy = await startChiefProxy({ socketPath: up.path, auditPath, token: TOKEN_A, maxBufferBytes: 1024, log: () => {} });
    assert.ok(proxy);
    try {
      const sock = net.createConnection({ host: "127.0.0.1", port: proxy.port });
      let rbuf = "";
      sock.on("error", () => {});
      sock.on("data", (d) => {
        rbuf += d.toString();
      });
      await new Promise((res) => sock.on("connect", res));
      sock.write(`${JSON.stringify({ id: "h1", method: HELLO_METHOD, params: { token: TOKEN_A } })}\n`);
      for (let i = 0; i < 20; i++) {
        await sleep(15);
        sock.write(`${JSON.stringify({ id: `s${i}`, method: "pane.report_agent", params: { pane_id: "chief-crew-scout", agent: "pi", state: "working" } })}\n`);
      }
      const forwarded = () => up.frames.filter((f) => f.method === "pane.report_agent").length;
      const deadline = Date.now() + 3000;
      while (forwarded() < 20 && Date.now() < deadline) await sleep(25);
      assert.equal(forwarded(), 20, "every complete frame forwarded — the stream's total traffic dwarfs the 1 KiB cap");
      assert.ok(!sock.destroyed, "the connection survived — the cap bounds the unconsumed buffer, not the stream");
      sock.destroy();
    } finally {
      proxy.stop();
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
