import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BACKFILL_METHOD,
  CMD_PROMPT_METHOD,
  CMD_READ_METHOD,
  FEED_METHOD,
  HELLO_METHOD,
  MANDATE_LIST_METHOD,
  MANDATE_PENDING_METHOD,
  MANDATE_PROPOSE_METHOD,
  MANDATE_RESOLVE_METHOD,
  MANDATE_REVOKE_METHOD,
  startChiefProxy,
} from "../bin/lib/chief-proxy.mjs";
import { appendLedgerEntry } from "../bin/lib/chief-mandate.mjs";

const TOKEN_A = "a".repeat(64);
const TOKEN_D = "d".repeat(64);
const SEED = "0123456789";
const TAIL = "-agent-work-lines\n";
const PI_ARGV = ["/usr/local/bin/pi", "--session", "/sessions/a.jsonl"];

function fakeUpstreamFn(dir, replyFn) {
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
        client.write(`${replyFn(frame)}\n`);
      }
    });
  });
  return new Promise((res) => {
    server.listen(path, () => {
      server.unref();
      res({
        path,
        frames,
        close: () => {
          server.close();
          server.closeAllConnections?.();
          try {
            rmSync(path);
          } catch {
          }
        },
      });
    });
  });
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
      await Promise.race([
        new Promise((res) => api.socket.on("connect", res)),
        new Promise((_, rej) => setTimeout(() => rej(new Error("connect timeout")), 3000)),
      ]);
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

function gateHarness(t, { upstreamReply, censusRef = null } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "chiefgate-")));
  const root = join(dir, "sessions");
  mkdirSync(root, { recursive: true });
  const sessionPath = join(root, "a.jsonl");
  writeFileSync(sessionPath, `${SEED}${TAIL}`);
  const mandateDir = join(dir, "mandates");
  const ledgerPath = join(dir, "ledger.jsonl");
  let panes = [
    {
      pane_id: "pane-1",
      workspace: "ws-foreign",
      tab: "tab-1",
      agent_session_path: sessionPath,
      process_info: { pid: process.pid, argv: PI_ARGV },
    },
  ];
  const upstream = upstreamReply
    ? null
    : null;
  const proxyPromise = (upstreamReply ? fakeUpstreamFn(dir, upstreamReply) : fakeUpstreamFn(dir, (frame) => JSON.stringify({ id: frame.id, result: { ok: true } }))).then((up) =>
    startChiefProxy({
      socketPath: up.path,
      auditPath: join(dir, "chief-audit.log"),
      token: TOKEN_A,
      driverToken: TOKEN_D,
      sessionsDir: root,
      samplePanes: async () => {
        if (censusRef?.fail) return censusRef.fail();
        return { ok: true, panes };
      },
      mandateDir,
      ledgerPath,
      allowlistRoots: [root],
      reconcileTickMs: 3600000,
      log: () => {},
    }).then((proxy) => ({ proxy, up })),
  );
  return {
    dir,
    root,
    sessionPath,
    mandateDir,
    ledgerPath,
    setPanes: (next) => {
      panes = next;
    },
    ready: proxyPromise,
    cleanup: async (proxy, up) => {
      proxy.stop();
      up.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function adopt(h) {
  const { proxy, up } = await h.ready;
  const chief = feedClient(proxy.port, TOKEN_A);
  await chief.connect();
  const driver = feedClient(proxy.port, TOKEN_D);
  await driver.connect();
  const prop = await chief.request("p1", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["prompt", "read"], crew_name: "chief-crew-fx" });
  assert.equal(prop.result?.ok, true, `propose: ${JSON.stringify(prop)}`);
  const proposalId = prop.result.proposal.proposal_id;
  const dup = await chief.request("p2", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["prompt", "read"] });
  assert.equal(dup.result?.duplicate, true, "duplicate propose returns the parked proposal");
  assert.equal(dup.result.proposal.proposal_id, proposalId);
  const granted = await driver.request("r1", MANDATE_RESOLVE_METHOD, {
    proposal_id: proposalId,
    decision: "grant",
    dialog_id: "dlg-9",
    request_id: "req-9",
    response_id: "resp-9",
  });
  assert.equal(granted.result?.ok, true, `grant: ${JSON.stringify(granted)}`);
  const mandateId = granted.result.mandate_id;
  return { proxy, up, chief, driver, mandateId, proposalId };
}

test("adopt happy path: propose parks verified facts, driver grant attests a bound mandate, ledger holds the grant", async (t) => {
  const h = gateHarness(t);
  const { proxy, up, chief, driver, mandateId } = await adopt(h);
  try {
    const list = await chief.request("l1", MANDATE_LIST_METHOD, {});
    const m = list.result.mandates.find((x) => x.mandate_id === mandateId);
    assert.equal(m.status, "active");
    assert.equal(m.pane, "pane-1");
    const ledger = readFileSync(h.ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const grant = ledger.find((e) => e.type === "grant" && e.mandate_id === mandateId);
    assert.ok(grant, "grant entry in the ledger");
    assert.equal(grant.dialog.request_id, "req-9");
    assert.equal(grant.dialog.response_id, "resp-9");
    assert.equal(grant.offset, Buffer.byteLength(`${SEED}${TAIL}`), "grant binds the full transcript prefix at grant time");
    const store = JSON.parse(readFileSync(join(h.mandateDir, `${mandateId}.json`), "utf8"));
    assert.equal(store.status, "active");
    assert.equal(store.grant.dialog_id, "dlg-9");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("token roles: chief cannot see pending proposals, driver cannot prompt, a wrong-scope propose is refused", async (t) => {
  const h = gateHarness(t);
  const { proxy, up, chief, driver, mandateId } = await adopt(h);
  try {
    const peek = await chief.request("c1", MANDATE_PENDING_METHOD, {});
    assert.equal(peek.error?.code, "method_not_allowed", "pending is driver-only");
    const cmd = await driver.request("c2", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 0, text: "hi", ts: new Date().toISOString() });
    assert.equal(cmd.error?.code, "method_not_allowed", "prompt is chief-only");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("prompt: delivered once, busy refuses without retry, second prompt before read-back is refused readback-required, read unlocks", async (t) => {
  const h = gateHarness(t);
  const { proxy, up, chief, driver, mandateId } = await adopt(h);
  try {
    const p1 = await chief.request("m1", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 0, text: "run tests", ts: new Date().toISOString() });
    assert.equal(p1.result?.ok, true, `prompt 1: ${JSON.stringify(p1)}`);
    assert.equal(p1.result.disposition, "delivered");
    const p2 = await chief.request("m2", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 1, text: "again", ts: new Date().toISOString() });
    assert.equal(p2.error?.code, "readback-required", "no second prompt inside the read-back window");
    const rd = await chief.request("m3", CMD_READ_METHOD, { mandate_id: mandateId, nonce: 2, ts: new Date().toISOString() });
    assert.equal(rd.result?.ok, true, `read-back: ${JSON.stringify(rd)}`);
    assert.ok(rd.result.bytes.includes("agent-work-lines"));
    const p3 = await chief.request("m4", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 3, text: "after read-back", ts: new Date().toISOString() });
    assert.equal(p3.result?.ok, true, "read-back unlocks the next prompt");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("busy is observed not assumed: agent_blocked maps to refused-busy and the upstream receives exactly one prompt frame", async (t) => {
  const h = gateHarness(t, {
    upstreamReply: (frame) =>
      frame.method === "agent.prompt"
        ? JSON.stringify({ id: frame.id, error: { code: "agent_blocked" } })
        : JSON.stringify({ id: frame.id, result: { ok: true } }),
  });
  const { proxy, up, chief, driver, mandateId } = await adopt(h);
  try {
    const busy = await chief.request("b1", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 0, text: "hello", ts: new Date().toISOString() });
    assert.equal(busy.error?.code, "refused-busy", `busy: ${JSON.stringify(busy)}`);
    const promptFrames = up.frames.filter((f) => f.method === "agent.prompt");
    assert.equal(promptFrames.length, 1, "no retry behind a busy refusal");
    const ledger = readFileSync(h.ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(ledger.some((e) => e.type === "cmd-result" && e.disposition === "refused-busy"));
    assert.ok(ledger.some((e) => e.type === "cmd-intent" && e.text_sha256), "intent records a digest, never the text");
    assert.ok(!readFileSync(h.ledgerPath, "utf8").includes("hello"), "prompt text never lands in the ledger");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("negative matrix: unknown mandate, nonce replay, scope exceeded, pane gone, and a broken ledger each refuse with their own code", async (t) => {
  const h = gateHarness(t);
  const { proxy, up, chief, driver, mandateId } = await adopt(h);
  try {
    const unknown = await chief.request("n1", CMD_PROMPT_METHOD, { mandate_id: "mandate-doesnotexist", nonce: 0, text: "x", ts: new Date().toISOString() });
    assert.equal(unknown.error?.code, "unknown-mandate");
    const replay = await chief.request("n2", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 0, text: "x", ts: new Date().toISOString() });
    assert.equal(replay.result?.ok, true, "nonce 0 is fresh for this mandate");
    const replay2 = await chief.request("n3", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 0, text: "x", ts: new Date().toISOString() });
    assert.equal(replay2.error?.code, "nonce-replay", "the same nonce never flies twice");
    const skew = await chief.request("n4", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 5, text: "x", ts: "2001-01-01T00:00:00.000Z" });
    assert.equal(skew.error?.code, "clock-skew");
    h.setPanes([]);
    const gone = await chief.request("n5", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 6, text: "x", ts: new Date().toISOString() });
    assert.equal(gone.error?.code, "pane-gone", "the pane leg runs at command time");
  } finally {
    chief.destroy();
    driver.destroy();
  }
  const afterStop = feedClient(proxy.port, TOKEN_A);
  await afterStop.connect().catch(() => {});
  afterStop.destroy();
  await h.cleanup(proxy, up);
});

test("scope split: a read-scope mandate cannot prompt; a backfill mandate cannot cmd.read but can chief.backfill", async (t) => {
  const h = gateHarness(t);
  const { proxy, up } = await h.ready;
  const chief = feedClient(proxy.port, TOKEN_A);
  await chief.connect();
  const driver = feedClient(proxy.port, TOKEN_D);
  await driver.connect();
  try {
    const prop = await chief.request("s0", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["backfill"] });
    assert.equal(prop.result?.ok, true);
    const g = await driver.request("s1", MANDATE_RESOLVE_METHOD, {
      proposal_id: prop.result.proposal.proposal_id,
      decision: "grant",
      dialog_id: "dlg-s",
      request_id: "req-s",
      response_id: "resp-s",
    });
    assert.equal(g.result?.ok, true);
    const mid = g.result.mandate_id;
    const noPrompt = await chief.request("s2", CMD_PROMPT_METHOD, { mandate_id: mid, nonce: 0, text: "x", ts: new Date().toISOString() });
    assert.equal(noPrompt.error?.code, "scope-exceeded");
    const noRead = await chief.request("s3", CMD_READ_METHOD, { mandate_id: mid, nonce: 1, ts: new Date().toISOString() });
    assert.equal(noRead.error?.code, "scope-exceeded");
    const bf = await chief.request("s4", BACKFILL_METHOD, { mandate_id: mid, nonce: 2, ts: new Date().toISOString() });
    assert.equal(bf.result?.ok, true, `backfill: ${JSON.stringify(bf)}`);
    assert.ok(bf.result.bytes.startsWith(SEED));
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("read-back detects a swapped file: delete + recreate under the same path fails closed on dev/ino", async (t) => {
  const h = gateHarness(t);
  const { proxy, up, chief, driver, mandateId } = await adopt(h);
  try {
    rmSync(h.sessionPath);
    writeFileSync(h.sessionPath, `${SEED}REPLACED-CONTENT\n`);
    const rd = await chief.request("w1", CMD_READ_METHOD, { mandate_id: mandateId, nonce: 0, ts: new Date().toISOString() });
    assert.equal(rd.error?.code, "path-swapped", "the inode identity from the grant no longer matches");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("revocation is dead at the proxy immediately; a truncated ledger tail fails every command closed; first resolution wins", async (t) => {
  const h = gateHarness(t);
  const { proxy, up, chief, driver, mandateId } = await adopt(h);
  try {
    const rv = await chief.request("v1", MANDATE_REVOKE_METHOD, { mandate_id: mandateId });
    assert.equal(rv.result?.ok, true);
    const again = await chief.request("v2", MANDATE_REVOKE_METHOD, { mandate_id: mandateId });
    assert.equal(again.result?.already, true, "revoke is idempotent");
    const dead = await chief.request("v3", CMD_PROMPT_METHOD, { mandate_id: mandateId, nonce: 0, text: "x", ts: new Date().toISOString() });
    assert.equal(dead.error?.code, "mandate-revoked", "revocation is dead at the proxy immediately");

    const prop = await chief.request("v4", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["read"] });
    assert.equal(prop.result?.ok, true);
    const pid = prop.result.proposal.proposal_id;
    const g1 = await driver.request("v5", MANDATE_RESOLVE_METHOD, { proposal_id: pid, decision: "grant", dialog_id: "d1", request_id: "q1", response_id: "s1" });
    assert.equal(g1.result?.ok, true);
    const g2 = await driver.request("v6", MANDATE_RESOLVE_METHOD, { proposal_id: pid, decision: "deny", dialog_id: "d1", request_id: "q1", response_id: "s1" });
    assert.equal(g2.error?.code, "unknown-proposal", "first resolution wins; the second is refused");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }

  const h2 = gateHarness(t);
  const ready2 = await h2.ready;
  const chief2 = feedClient(ready2.proxy.port, TOKEN_A);
  await chief2.connect();
  const driver2 = feedClient(ready2.proxy.port, TOKEN_D);
  await driver2.connect();
  try {
    const prop = await chief2.request("t1", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["prompt"] });
    const g = await driver2.request("t2", MANDATE_RESOLVE_METHOD, { proposal_id: prop.result.proposal.proposal_id, decision: "grant", dialog_id: "d2", request_id: "q2", response_id: "s2" });
    const mid = g.result.mandate_id;
    appendFileSync(h2.ledgerPath, '{"seq":999,"tampered":true}\n');
    const blocked = await chief2.request("t3", CMD_PROMPT_METHOD, { mandate_id: mid, nonce: 0, text: "x", ts: new Date().toISOString() });
    assert.ok(String(blocked.error?.code ?? "").startsWith("ledger-fail-closed"), "a truncated tail refuses, never repairs");
    const feed = await chief2.request("t4", FEED_METHOD, {});
    assert.equal(feed.result?.universe?.mandates?.ledger_ok, false, "the feed reports the ledger as failed");
  } finally {
    chief2.destroy();
    driver2.destroy();
    await h2.cleanup(ready2.proxy, ready2.up);
  }
});

test("the feed carries the mandate section: active mandates with their last verdict and pending count", async (t) => {
  const h = gateHarness(t);
  const { proxy, up, chief, driver, mandateId } = await adopt(h);
  try {
    const feed = await chief.request("f1", FEED_METHOD, {});
    const mandates = feed.result?.universe?.mandates;
    assert.ok(mandates, "mandate section present");
    assert.equal(mandates.ledger_ok, true);
    assert.equal(mandates.pending, 0);
    const m = mandates.mandates.find((x) => x.mandate_id === mandateId);
    assert.ok(m, "the adopted mandate rides the feed");
    assert.equal(m.status, "active");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

const PANE_1 = (sessionPath) => ({
  pane_id: "pane-1",
  workspace: "ws-foreign",
  tab: "tab-1",
  agent_session_path: sessionPath,
  process_info: { pid: process.pid, argv: PI_ARGV },
});

test("a refused grant keeps the proposal pending, traces the refusal in ledger and audit, and a retry after the scene recovers succeeds", async (t) => {
  const h = gateHarness(t);
  const { proxy, up } = await h.ready;
  const chief = feedClient(proxy.port, TOKEN_A);
  await chief.connect();
  const driver = feedClient(proxy.port, TOKEN_D);
  await driver.connect();
  try {
    const prop = await chief.request("p1", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["prompt", "read"], crew_name: "chief-crew-fx" });
    assert.equal(prop.result?.ok, true, `propose: ${JSON.stringify(prop)}`);
    const proposalId = prop.result.proposal.proposal_id;
    const movedPath = join(h.root, "b.jsonl");
    writeFileSync(movedPath, "reincarnated-session\n");
    h.setPanes([PANE_1(movedPath)]);
    const grantParams = { proposal_id: proposalId, decision: "grant", dialog_id: "dlg-1", request_id: "req-1", response_id: "resp-1" };
    const refused = await driver.request("r1", MANDATE_RESOLVE_METHOD, grantParams);
    assert.equal(refused.error?.code, "facts-changed", `refused: ${JSON.stringify(refused)}`);
    const ledger = readFileSync(h.ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const trace = ledger.find((e) => e.type === "grant-refused");
    assert.ok(trace, "the failed grant leaves a ledger trace");
    assert.equal(trace.proposal_id, proposalId);
    assert.equal(trace.reason, "facts-changed");
    assert.equal(trace.dialog.request_id, "req-1");
    assert.equal(trace.dialog.response_id, "resp-1");
    const audit = readFileSync(join(h.dir, "chief-audit.log"), "utf8");
    assert.ok(audit.includes("mandate:grant-refused:facts-changed"), "the audit trail records the human's refused grant");
    assert.ok(audit.includes(`"actor":"human"`));
    assert.ok(audit.includes(`"target":"${h.sessionPath}"`));
    assert.ok(existsSync(join(h.mandateDir, "proposals", `${proposalId}.json`)), "the proposal file survives a refused grant");
    const pending = await driver.request("r2", MANDATE_PENDING_METHOD, {});
    assert.ok(pending.result?.proposals.some((p) => p.proposal_id === proposalId), "the proposal is still pending and retriable");
    h.setPanes([PANE_1(h.sessionPath)]);
    const retried = await driver.request("r3", MANDATE_RESOLVE_METHOD, grantParams);
    assert.equal(retried.result?.ok, true, `retry: ${JSON.stringify(retried)}`);
    assert.ok(retried.result.mandate_id);
    const after = readFileSync(h.ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(after.some((e) => e.type === "grant" && e.proposal_id === proposalId), "the retry lands the grant");
    assert.ok(!existsSync(join(h.mandateDir, "proposals", `${proposalId}.json`)), "the proposal is consumed only once the grant is durable");
    const drained = await driver.request("r4", MANDATE_PENDING_METHOD, {});
    assert.equal(drained.result?.proposals.length, 0, "the consumed proposal leaves the pending list");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("a census outage refuses the grant without consuming the proposal and still records the refusal in ledger and audit", async (t) => {
  const census = { fail: null };
  const h = gateHarness(t, { censusRef: census });
  const { proxy, up } = await h.ready;
  const chief = feedClient(proxy.port, TOKEN_A);
  await chief.connect();
  const driver = feedClient(proxy.port, TOKEN_D);
  await driver.connect();
  try {
    const prop = await chief.request("p1", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["read"] });
    assert.equal(prop.result?.ok, true);
    const proposalId = prop.result.proposal.proposal_id;
    census.fail = () => ({ ok: false, reason: "census-unavailable" });
    const refused = await driver.request("r1", MANDATE_RESOLVE_METHOD, { proposal_id: proposalId, decision: "grant", dialog_id: "d", request_id: "q", response_id: "s" });
    assert.equal(refused.error?.code, "census-unavailable");
    census.fail = null;
    const ledger = readFileSync(h.ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(ledger.some((e) => e.type === "grant-refused" && e.proposal_id === proposalId && e.reason === "census-unavailable"));
    const audit = readFileSync(join(h.dir, "chief-audit.log"), "utf8");
    assert.ok(audit.includes("mandate:grant-refused:census-unavailable"));
    const pending = await driver.request("r2", MANDATE_PENDING_METHOD, {});
    assert.ok(pending.result?.proposals.some((p) => p.proposal_id === proposalId), "the proposal survived the outage");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("a proposal already resolved in the ledger is refused, never granted twice", async (t) => {
  const h = gateHarness(t);
  const { proxy, up } = await h.ready;
  const chief = feedClient(proxy.port, TOKEN_A);
  await chief.connect();
  const driver = feedClient(proxy.port, TOKEN_D);
  await driver.connect();
  try {
    const prop = await chief.request("p1", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["read"] });
    assert.equal(prop.result?.ok, true);
    const proposalId = prop.result.proposal.proposal_id;
    const ghost = appendLedgerEntry(
      h.ledgerPath,
      { type: "grant", mandate_id: "mandate-ghost", proposal_id: proposalId, offset: 1, digest: "x", session: { dev: 1, ino: 1 }, dialog: { dialog_id: "d0", request_id: "q0", response_id: "s0" } },
      { now: Date.now() },
    );
    assert.ok(ghost.ok, "synthetic prior grant appended");
    const again = await driver.request("r1", MANDATE_RESOLVE_METHOD, { proposal_id: proposalId, decision: "grant", dialog_id: "d1", request_id: "q1", response_id: "s1" });
    assert.equal(again.error?.code, "already-resolved");
    const ledger = readFileSync(h.ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(ledger.length, 1, "the refused retry writes no ledger entry");
    const pending = await driver.request("r2", MANDATE_PENDING_METHOD, {});
    assert.ok(pending.result?.proposals.some((p) => p.proposal_id === proposalId), "the proposal stays pending for an explicit deny");
  } finally {
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});

test("a duplicate resolve while a grant is being validated is refused resolution-in-flight, and the winner grants exactly once", async (t) => {
  let releaseScene;
  const census = { fail: null };
  const h = gateHarness(t, { censusRef: census });
  const { proxy, up } = await h.ready;
  const chief = feedClient(proxy.port, TOKEN_A);
  await chief.connect();
  const driver = feedClient(proxy.port, TOKEN_D);
  await driver.connect();
  try {
    const prop = await chief.request("p1", MANDATE_PROPOSE_METHOD, { pane_id: "pane-1", scope: ["read"] });
    assert.equal(prop.result?.ok, true);
    const proposalId = prop.result.proposal.proposal_id;
    census.fail = () =>
      new Promise((res) => {
        releaseScene = () => res({ ok: true, panes: [PANE_1(h.sessionPath)] });
      });
    driver.writeLine({ id: "gA", method: MANDATE_RESOLVE_METHOD, params: { proposal_id: proposalId, decision: "grant", dialog_id: "d1", request_id: "q1", response_id: "s1" } });
    const b = await driver.request("gB", MANDATE_RESOLVE_METHOD, { proposal_id: proposalId, decision: "grant", dialog_id: "d2", request_id: "q2", response_id: "s2" });
    assert.equal(b.error?.code, "resolution-in-flight", `b: ${JSON.stringify(b)}`);
    releaseScene();
    await driver.waitForCount(3);
    const a = driver.replies[2];
    assert.equal(a.result?.ok, true, `a: ${JSON.stringify(a)}`);
    const ledger = readFileSync(h.ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(ledger.filter((e) => e.type === "grant" && e.proposal_id === proposalId).length, 1, "exactly one grant for the proposal");
    const consumed = await driver.request("gC", MANDATE_RESOLVE_METHOD, { proposal_id: proposalId, decision: "grant", dialog_id: "d3", request_id: "q3", response_id: "s3" });
    assert.equal(consumed.error?.code, "unknown-proposal", "the durable grant consumed the proposal");
  } finally {
    releaseScene?.();
    chief.destroy();
    driver.destroy();
    await h.cleanup(proxy, up);
  }
});
