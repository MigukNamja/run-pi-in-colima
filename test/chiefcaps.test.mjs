import net from "node:net";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_MAX_FRAMES_PER_CONNECTION,
  HELLO_METHOD,
  errorFrameLine,
  startChiefProxy,
} from "../bin/lib/chief-proxy.mjs";

const TOKEN_A = "a".repeat(64);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeUpstream(sockPath) {
  let received = 0;
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const id = JSON.parse(buf.slice(0, nl)).id;
        buf = buf.slice(nl + 1);
        received += 1;
        client.write(`${JSON.stringify({ id, result: { ok: true } })}\n`);
      }
    });
    client.on("error", () => {});
  });
  return new Promise((res, rej) => {
    server.once("error", rej);
    server.listen(sockPath, () => res({
      path: sockPath,
      server,
      get received() {
        return received;
      },
    }));
  });
}

async function startProxy(dir) {
  const auditPath = join(dir, "chief-audit.log");
  writeFileSync(auditPath, "");
  const up = await fakeUpstream(join(dir, "fake.sock"));
  const proxy = await startChiefProxy({ socketPath: up.path, auditPath, token: TOKEN_A, log: () => {} });
  assert.ok(proxy, "proxy starts against a live upstream");
  return {
    proxy,
    auditPath,
    up,
    cleanup: () => {
      proxy.stop();
      up.server.close();
      up.server.closeAllConnections?.();
    },
  };
}

function readAuditLines(auditPath) {
  return readFileSync(auditPath, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function collectLines(sock) {
  let buf = "";
  const replies = [];
  sock.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) replies.push(JSON.parse(line));
    }
  });
  return replies;
}

const send = (sock, id, method, params) => sock.write(`${JSON.stringify({ id, method, params })}\n`);

async function openAuthedConnection(port) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const sock = net.createConnection({ host: "127.0.0.1", port });
    sock.setNoDelay(true);
    const replies = collectLines(sock);
    send(sock, "hello", HELLO_METHOD, { token: TOKEN_A });
    const authed = await Promise.race([
      new Promise((res) => {
        const t = setInterval(() => {
          if (replies.length > 0) {
            clearInterval(t);
            res(replies[0].result?.ok === true);
          }
        }, 5);
        setTimeout(() => {
          clearInterval(t);
          res(false);
        }, 500);
      }),
      new Promise((res) => sock.once("close", () => res(false))),
    ]);
    if (authed) return { sock, replies };
    sock.destroy();
    await sleep(20);
  }
  throw new Error("no free connection slot — the server never released the recycled ones");
}

async function waitFor(pred, tries = 200, everyMs = 5) {
  for (let i = 0; i < tries; i++) {
    if (pred()) return true;
    await sleep(everyMs);
  }
  return false;
}

test("connection cap: 16 connections authenticate, the 17th is destroyed pre-auth, held connections keep forwarding", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefcapconn-"));
  try {
    const { proxy, auditPath, cleanup } = await startProxy(dir);
    const holders = [];
    try {
      for (let i = 0; i < DEFAULT_MAX_CONNECTIONS; i++) {
        const h = await openAuthedConnection(proxy.port);
        holders.push(h);
        assert.equal(h.replies[0].result?.ok, true, `connection ${i + 1} authenticates`);
      }
      assert.equal(holders.length, DEFAULT_MAX_CONNECTIONS);
      const refusal = net.createConnection({ host: "127.0.0.1", port: proxy.port });
      refusal.setNoDelay(true);
      refusal.on("error", () => {});
      const refusalReplies = collectLines(refusal);
      send(refusal, "hello", HELLO_METHOD, { token: TOKEN_A });
      const refusalOutcome = await Promise.race([
        new Promise((res) => {
          const t = setInterval(() => {
            if (refusalReplies.length > 0) {
              clearInterval(t);
              res("replied");
            }
          }, 5);
          setTimeout(() => {
            clearInterval(t);
            res("timeout");
          }, 1000);
        }),
        new Promise((res) => refusal.once("close", () => res("closed"))),
      ]);
      refusal.destroy();
      assert.equal(refusalOutcome, "closed", "the (cap+1)-th connection is destroyed before auth — no hello reply, no error frame");
      assert.equal(refusalReplies.length, 0, "the refusal carries no reply data");
      const pin = holders[DEFAULT_MAX_CONNECTIONS - 1];
      send(pin.sock, "pin", "pane.report_agent", { pane_id: "chief-crew-cappin", agent: "pi", state: "working" });
      const pinned = await waitFor(() => pin.replies.some((r) => r.id === "pin" && r.result?.ok === true));
      assert.ok(pinned, "a held connection still forwards through the proxy after the refusal");
      const audit = readAuditLines(auditPath);
      const hellos = audit.filter((l) => l.action_class === "auth:hello");
      assert.equal(hellos.length, DEFAULT_MAX_CONNECTIONS, "exactly one audit line per admitted connection");
      assert.ok(hellos.every((l) => l.decision === "ALLOW"), "the cap refusal never writes an auth:hello line, DENY or otherwise");
      assert.equal(audit.filter((l) => l.decision === "DENY").length, 0, "a cap refusal is a socket teardown, not an audit-line decision");
    } finally {
      for (const h of holders) h.sock.destroy();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("frame cap: 128 reports forward per connection, the 129th draws cap_exceeded and the connection closes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiefcapframe-"));
  try {
    const { proxy, auditPath, up, cleanup } = await startProxy(dir);
    const holder = await openAuthedConnection(proxy.port);
    try {
      for (let i = 0; i < DEFAULT_MAX_FRAMES_PER_CONNECTION; i++) {
        send(holder.sock, `f${i}`, "pane.report_agent", { pane_id: "chief-crew-framecap", agent: "pi", state: "working" });
      }
      const allInCap = await waitFor(() => holder.replies.filter((r) => r.id?.startsWith("f") && r.result?.ok).length >= DEFAULT_MAX_FRAMES_PER_CONNECTION);
      assert.ok(allInCap, `all ${DEFAULT_MAX_FRAMES_PER_CONNECTION} in-cap frames forward`);
      assert.equal(up.received, DEFAULT_MAX_FRAMES_PER_CONNECTION, "the upstream saw exactly the in-cap frames");
      const closed = new Promise((res) => holder.sock.once("close", () => res(true)));
      send(holder.sock, "f-over", "pane.report_agent", { pane_id: "chief-crew-framecap", agent: "pi", state: "working" });
      const capErrorArrived = await waitFor(() => holder.replies.some((r) => r.error));
      assert.ok(capErrorArrived, "the over-cap frame draws an error frame");
      const capError = holder.replies.find((r) => r.error);
      assert.equal(capError.error.code, "cap_exceeded");
      assert.ok(!(capError.id?.startsWith("f-over")), "the cap error is not a forwarding result for the over-cap frame");
      const didClose = await Promise.race([closed, sleep(1000).then(() => false)]);
      assert.ok(didClose, "the proxy closes the connection after the cap refusal");
      await sleep(50);
      assert.equal(holder.replies.filter((r) => r.id?.startsWith("f") && r.result?.ok).length, DEFAULT_MAX_FRAMES_PER_CONNECTION, "no frame past the cap forwards");
      assert.equal(up.received, DEFAULT_MAX_FRAMES_PER_CONNECTION, "the upstream count stays pinned at the cap");
      const audit = readAuditLines(auditPath);
      const allows = audit.filter((l) => l.decision === "ALLOW" && l.action_class.startsWith("report-class:pane."));
      assert.equal(allows.length, DEFAULT_MAX_FRAMES_PER_CONNECTION, "the audit records exactly the forwarded reports");
      const capDenies = audit.filter((l) => l.action_class === "frame:cap");
      assert.equal(capDenies.length, 1, "the frame-cap refusal writes exactly one frame:cap DENY line");
      assert.equal(capDenies[0].decision, "DENY");
      assert.equal(audit.filter((l) => l.action_class.startsWith("refused:")).length, 0, "the namespace is clean — no refused:* DENYs pollute the cap measurement");
      assert.equal(DEFAULT_MAX_FRAMES_PER_CONNECTION, 128);
    } finally {
      holder.sock.destroy();
      cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("errorFrameLine keeps the id on error replies (the shape the frame-cap refusal path relies on)", () => {
  const parsed = JSON.parse(errorFrameLine("f-over", "cap_exceeded", "connection frame budget exhausted"));
  assert.equal(parsed.id, "f-over");
  assert.equal(parsed.error.code, "cap_exceeded");
  assert.equal(parsed.error.message, "connection frame budget exhausted");
});
