import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  ADOPTION_MARKER,
  CLIENT_OUT_CAP_BYTES,
  DEFAULT_DIALOG_SLA_MS,
  DIALOG_METHODS,
  MAX_FRAME_BYTES,
  SINK_SPILL_CAP_BYTES,
  adoptionDecisionFromResponse,
  createLineReader,
  dialogDeadlineMs,
  envInt,
  offerDialogRecord,
  parseAdoptionMarker,
  piArgv,
  recordToJson,
} from "../bin/lib/chief-rpc-driver.mjs";

const DRIVER = new URL("../bin/lib/chief-rpc-driver.mjs", import.meta.url).pathname;

function tmpRoot() {
  return mkdtempSync(join(tmpdir(), "chief-rpc-driver-"));
}

const FAKE_PI = `#!/usr/bin/env node
const fs = require("node:fs");
const log = process.env.FAKE_PI_LOG;
const eofCode = Number.parseInt(process.env.FAKE_PI_EOF_CODE ?? "0", 10);
const holdEof = process.env.FAKE_PI_HOLD_EOF === "1";
const hangRun = process.env.FAKE_PI_HANG_RUN === "1";
const disposition = process.env.FAKE_PI_DISPOSITION ?? "started";
let lastAssistantText = process.env.FAKE_PI_ASSISTANT_TEXT ?? null;
const append = (s) => fs.appendFileSync(log, s + "\\n");
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
process.stdin.setEncoding("utf8");
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\\n")) !== -1) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    append("RECV " + line);
    let frame;
    try { frame = JSON.parse(line); } catch { append("PARSE-FAIL " + line); continue; }
    const id = frame.id;
    switch (frame.type) {
      case "get_state":
        emit({ id, type: "response", command: "get_state", success: true, data: { cwd: "/home/chief/firstmate" } });
        break;
      case "emit_event":
        emit({ type: "agent_start" });
        emit({ type: "agent_settled", aborted: false });
        break;
      case "dialog":
        emit({ type: "extension_ui_request", id: frame.dialogId, method: frame.method, title: frame.title ?? "Allow?" });
        break;
      case "dialog_timeout":
        emit({ type: "extension_ui_request", id: frame.dialogId, method: frame.method, title: "t", timeout: frame.timeout });
        break;
      case "get_last_assistant_text":
        emit({ id, type: "response", command: "get_last_assistant_text", success: true, data: { text: lastAssistantText } });
        break;
      case "prompt":
        if (process.env.FAKE_PI_REJECT_PROMPT === "1") {
          emit({ id, type: "response", command: "prompt", success: false, error: "agent is streaming" });
          break;
        }
        emit({ id, type: "response", command: "prompt", success: true, data: { disposition } });
        if (disposition !== "handled" && !hangRun) {
          emit({ type: "agent_start" });
          emit({ type: "agent_settled", aborted: process.env.FAKE_PI_ABORT_SETTLE === "1" });
        }
        break;
      case "crash":
        process.exit(3);
        break;
      case "noop":
        break;
      default:
        emit({ id, type: "response", command: frame.type, success: true, data: {} });
    }
  }
});
process.stdin.on("end", () => {
  append("EOF");
  if (holdEof) {
    setInterval(() => {}, 3600000);
    return;
  }
  process.exit(eofCode);
});
process.on("SIGTERM", () => { append("SIGTERM"); process.exit(0); });
if (process.env.FAKE_PI_SELF_DIALOG) {
  setTimeout(() => emit({ type: "extension_ui_request", id: process.env.FAKE_PI_SELF_DIALOG, method: "select", title: "unattended?" }), 120);
}
if (process.env.FAKE_PI_MARKER_DIALOG) {
  setTimeout(() => emit({ type: "extension_ui_request", id: process.env.FAKE_PI_MARKER_DIALOG, method: "confirm", title: "adopt?", message: "Adopt this session under chief command authority? chief.adopt.request:" + (process.env.FAKE_PI_MARKER_PATH ?? "") }), 120);
}
`;

function writeFixture(dir) {
  const fakePiPath = join(dir, "fake-pi.cjs");
  const piLog = join(dir, "pi.log");
  writeFileSync(fakePiPath, FAKE_PI);
  writeFileSync(piLog, "");
  return { fakePiPath, piLog };
}

function endAfterReply(child, seen, pattern, deadlineMs = 10000) {
  child.stdin.on("error", () => {});
  const started = Date.now();
  const poll = setInterval(() => {
    if (pattern.test(seen())) {
      clearInterval(poll);
      child.stdin.end();
      return;
    }
    if (Date.now() - started > deadlineMs) {
      clearInterval(poll);
      child.stdin.end();
    }
  }, 10);
  child.once("exit", () => clearInterval(poll));
}

function startDriver(dir, extraEnv = {}) {
  const socket = join(dir, "drv.sock");
  const { fakePiPath, piLog } = writeFixture(dir);
  const child = spawn(process.execPath, [DRIVER, "serve"], {
    env: {
      ...process.env,
      CHIEF_RPC_SOCKET: socket,
      CHIEF_RPC_PI_CMD: process.execPath,
      CHIEF_RPC_PI_ARGS: fakePiPath,
      FAKE_PI_LOG: piLog,
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  liveDrivers.add(child);
  child.once("exit", () => liveDrivers.delete(child));
  const outChunks = [];
  const errChunks = [];
  child.stdout.on("data", (d) => outChunks.push(d));
  child.stderr.on("data", (d) => errChunks.push(d));
  const waitReady = async () => {
    for (let i = 0; i < 150; i += 1) {
      if (Buffer.concat(errChunks).toString().includes("serving pi rpc")) return;
      await delay(30);
    }
    throw new Error(`driver never became ready: ${Buffer.concat(errChunks).toString()}`);
  };
  return {
    child,
    socket,
    driverOut: () => Buffer.concat(outChunks).toString(),
    driverErr: () => Buffer.concat(errChunks).toString(),
    piLogText: () => readFileSync(piLog, "utf8"),
    waitReady,
    stop: () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    },
  };
}

const openSocks = new Set();
const liveDrivers = new Set();

function connectClient(socket) {
  const sock = net.connect(socket);
  openSocks.add(sock);
  sock.once("close", () => openSocks.delete(sock));
  const records = [];
  let buf = Buffer.alloc(0);
  sock.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    let nl;
    while ((nl = buf.indexOf(0x0a)) !== -1) {
      const line = buf.subarray(0, nl);
      buf = buf.subarray(nl + 1);
      records.push(JSON.parse(line.toString("utf8")));
    }
  });
  const send = (obj) => sock.write(`${JSON.stringify(obj)}\n`);
  const waitFor = async (predicate, ms = 4000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const hit = records.find(predicate);
      if (hit) return hit;
      await delay(25);
    }
    throw new Error(`no record matched; got ${JSON.stringify(records)}`);
  };
  return { sock, records, send, waitFor };
}

async function waitExit(child, ms = 10000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("driver did not exit")), ms);
    child.once("exit", (code, signal) => {
      clearTimeout(t);
      resolve({ code, signal });
    });
  });
}

async function waitForPiResponse(piLogText, dialogId, ms) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const lines = piLogText()
      .split("\n")
      .filter((l) => l.startsWith("RECV") && l.includes("extension_ui_response") && l.includes(dialogId));
    if (lines.length > 0) return JSON.parse(lines[0].slice("RECV ".length));
    await delay(30);
  }
  throw new Error(`no extension_ui_response for ${dialogId} within ${ms}ms; pi log: ${piLogText()}`);
}

test.after(() => {
  for (const sock of openSocks) sock.destroy();
  for (const child of liveDrivers) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
});

test("framing: LF-only records — CRLF stripped inbound, U+2028 inside strings never a boundary (A1.4.2)", () => {
  const lines = [];
  const reader = createLineReader((line) => lines.push(line.toString("utf8")));
  reader.push(Buffer.from('{"a":1}\r\n{"b":"x\u2028y"}\npar'));
  reader.push(Buffer.from("tial\n"));
  assert.deepEqual(lines, ['{"a":1}', '{"b":"x\u2028y"}', "partial"]);
  const overflow = [];
  const capped = createLineReader(() => overflow.push(1), { maxBytes: 8, onOverflow: () => overflow.push(-1) });
  capped.push(Buffer.from("123456789012"));
  assert.deepEqual(overflow, [-1], "unframed data past the cap overflows instead of growing unbounded");
  const after = [];
  const recovers = createLineReader((l) => after.push(l.toString()), { maxBytes: 4, onOverflow: () => after.push("OVF") });
  recovers.push(Buffer.from("toolongwithoutlinebreak"));
  recovers.push(Buffer.from("ok\n"));
  assert.deepEqual(after, ["OVF", "ok"], "the reader keeps serving frames after an overflow");
});

test("dialogDeadline: a request's own shorter declared timeout wins; SLA otherwise (A1.4.4)", () => {
  assert.equal(dialogDeadlineMs({ timeout: 5000 }, DEFAULT_DIALOG_SLA_MS), 5000);
  assert.equal(dialogDeadlineMs({}, DEFAULT_DIALOG_SLA_MS), DEFAULT_DIALOG_SLA_MS);
  assert.equal(dialogDeadlineMs({ timeout: 99999 }, 1234), 1234);
  assert.equal(dialogDeadlineMs({ timeout: 0 }, 30000), 30000);
});

test("piArgv: the test seam pins the pi command; production default is pi --mode rpc", () => {
  assert.deepEqual(piArgv({}), ["pi", ["--mode", "rpc"]]);
  assert.deepEqual(piArgv({ CHIEF_RPC_PI_CMD: "/x/fake", CHIEF_RPC_PI_ARGS: "--mode rpc" }), ["/x/fake", ["--mode", "rpc"]]);
});

test("envInt: absent or non-numeric falls back; zero is a legal explicit value", () => {
  assert.equal(envInt(undefined, 7), 7);
  assert.equal(envInt("abc", 7), 7);
  assert.equal(envInt("0", 7), 0);
  assert.equal(envInt("-3", 7), 7);
});

test("recordToJson: parse failures are reported, never thrown", () => {
  assert.equal(recordToJson(Buffer.from('{"ok":true}')).ok, true);
  assert.equal(recordToJson(Buffer.from("not json")).ok, false);
});

test("the dialog policy names exactly the four blocking methods (A1.4.4)", () => {
  assert.deepEqual([...DIALOG_METHODS].sort(), ["confirm", "editor", "input", "select"]);
});

test("bounds are finite: client outbound cap, sink spill cap, frame cap", () => {
  assert.equal(CLIENT_OUT_CAP_BYTES, 8 * 1024 * 1024);
  assert.equal(SINK_SPILL_CAP_BYTES, 16 * 1024 * 1024);
  assert.equal(MAX_FRAME_BYTES, 4 * 1024 * 1024);
});

test("serve: a client's get_state is answered with its id, and every attached client sees the stream (A1.2)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir);
  await drv.waitReady();
  const a = connectClient(drv.socket);
  const b = connectClient(drv.socket);
  await delay(150);
  a.send({ id: "req-a", type: "get_state" });
  const respA = await a.waitFor((r) => r.type === "response" && r.id === "req-a");
  assert.equal(respA.command, "get_state");
  assert.equal(respA.success, true);
  const seenByB = await b.waitFor((r) => r.type === "response" && r.id === "req-a");
  assert.equal(seenByB.id, "req-a", "broadcast reaches the second client, correlated by the same id");
  b.send({ id: "req-b", type: "emit_event" });
  const evt = await a.waitFor((r) => r.type === "agent_settled");
  assert.equal(evt.aborted, false);
  assert.match(drv.piLogText(), /RECV \{"id":"req-a","type":"get_state"\}/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("the whole point: client deaths never propagate to pi as EOF (A1.4.1)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir);
  await drv.waitReady();
  for (const n of [1, 2, 3]) {
    const c = connectClient(drv.socket);
    await delay(100);
    c.send({ id: `kill-${n}`, type: "get_state" });
    await c.waitFor((r) => r.id === `kill-${n}`);
    c.sock.destroy();
    await delay(80);
  }
  const survivor = connectClient(drv.socket);
  await delay(100);
  survivor.send({ id: "after", type: "emit_event" });
  await survivor.waitFor((r) => r.type === "agent_settled");
  const log = drv.piLogText();
  assert.ok(!log.includes("EOF"), `pi must never see stdin EOF from client deaths; log: ${log}`);
  assert.match(log, /kill-1/);
  assert.match(log, /kill-3/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("unattended records still reach the driver's stdout — the docker-logs sink (A1.4.3)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir);
  await drv.waitReady();
  const c = connectClient(drv.socket);
  await delay(100);
  c.send({ id: "sink", type: "emit_event" });
  await c.waitFor((r) => r.type === "agent_settled");
  c.sock.destroy();
  await delay(150);
  assert.match(drv.driverOut(), /"type":"agent_settled"/, "the record landed on driver stdout");
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("dialog: unattended at arrival — cancelled immediately with logged reason (A1.4.4)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { CHIEF_DIALOG_SLA_MS: "60000", FAKE_PI_SELF_DIALOG: "d-none" });
  await drv.waitReady();
  const start = Date.now();
  const frames = await waitForPiResponse(drv.piLogText, "d-none", 4000);
  const elapsed = Date.now() - start;
  assert.equal(frames.cancelled, true, "no client attached — the dialog is cancelled at once, never held");
  assert.ok(elapsed < 1500, `immediate cancel, not an SLA wait (took ${elapsed}ms)`);
  assert.match(drv.driverErr(), /dialog d-none cancelled \(no client attached\)/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("dialog: attached client silent past the SLA — cancelled + logged (A1.4.4)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { CHIEF_DIALOG_SLA_MS: "300" });
  await drv.waitReady();
  const c = connectClient(drv.socket);
  await delay(100);
  c.send({ id: "ask", type: "dialog", dialogId: "d-sla", method: "select" });
  const start = Date.now();
  const frames = await waitForPiResponse(drv.piLogText, "d-sla", 4000);
  const elapsed = Date.now() - start;
  assert.equal(frames.cancelled, true, "unanswered past the SLA, the driver answers cancelled");
  assert.ok(elapsed >= 250, `cancel must wait out the SLA, not fire instantly (took ${elapsed}ms)`);
  assert.match(drv.driverErr(), /dialog d-sla cancelled \(SLA expired/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("dialog: a client's answer wins, is forwarded as-received, and late answers are dropped (A1.4.4)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { CHIEF_DIALOG_SLA_MS: "60000" });
  await drv.waitReady();
  const a = connectClient(drv.socket);
  const b = connectClient(drv.socket);
  await delay(150);
  a.send({ id: "ask", type: "dialog", dialogId: "d-ans", method: "select" });
  await a.waitFor((r) => r.type === "extension_ui_request" && r.id === "d-ans");
  await b.waitFor((r) => r.type === "extension_ui_request" && r.id === "d-ans");
  a.send({ type: "extension_ui_response", id: "d-ans", value: "Allow" });
  await delay(200);
  b.send({ type: "extension_ui_response", id: "d-ans", value: "Block" });
  await delay(250);
  const log = drv.piLogText();
  const responses = log.split("\n").filter((l) => l.startsWith("RECV") && l.includes("extension_ui_response"));
  assert.equal(responses.length, 1, `first matching response wins; pi must see exactly one: ${responses.join(" | ")}`);
  assert.match(responses[0], /"value":"Allow"/);
  assert.doesNotMatch(responses[0], /"value":"Block"/);
  assert.match(drv.driverErr(), /dialog d-ans answered by a client/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("dialog: a request's own shorter declared timeout is honored (A1.4.4)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { CHIEF_DIALOG_SLA_MS: "60000" });
  await drv.waitReady();
  const c = connectClient(drv.socket);
  await delay(100);
  c.send({ id: "ask", type: "dialog_timeout", dialogId: "d-t", method: "input", timeout: 250 });
  const start = Date.now();
  const frames = await waitForPiResponse(drv.piLogText, "d-t", 4000);
  const elapsed = Date.now() - start;
  assert.equal(frames.cancelled, true);
  assert.ok(elapsed < 1500, `the declared 250ms timeout must win over the 60s SLA (took ${elapsed}ms)`);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("dialog: the last client detaching cancels a pending dialog (A1.4.4 unattended posture)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { CHIEF_DIALOG_SLA_MS: "60000" });
  await drv.waitReady();
  const c = connectClient(drv.socket);
  await delay(100);
  c.send({ id: "ask", type: "dialog", dialogId: "d-det", method: "confirm" });
  await c.waitFor((r) => r.type === "extension_ui_request" && r.id === "d-det");
  c.sock.destroy();
  const frames = await waitForPiResponse(drv.piLogText, "d-det", 4000);
  assert.equal(frames.cancelled, true, "no client attached anymore — the dialog is cancelled, never held");
  assert.match(drv.driverErr(), /dialog d-det cancelled \(no client attached\)/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("client garbage: parse-error response to that client only; pi stdin untouched", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir);
  await drv.waitReady();
  const a = connectClient(drv.socket);
  await delay(100);
  a.sock.write("this is not json\n");
  const parsed = await a.waitFor((r) => r.type === "response" && r.command === "parse");
  assert.equal(parsed.success, false);
  assert.match(parsed.error, /failed to parse client frame/);
  a.send({ id: "after-garbage", type: "get_state" });
  await a.waitFor((r) => r.id === "after-garbage");
  assert.ok(!drv.piLogText().includes("this is not json"), "garbage must never reach pi");
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("teardown: TERM closes pi's stdin — pi exits orderly and the driver exits with pi's status (A1.3)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { FAKE_PI_EOF_CODE: "3" });
  await drv.waitReady();
  const start = Date.now();
  drv.child.kill("SIGTERM");
  const { code } = await waitExit(drv.child);
  const elapsed = Date.now() - start;
  assert.equal(code, 3, "the driver exits with pi's status");
  assert.ok(elapsed < 4200, `orderly teardown must sit inside the 3.5s bound + flush window, with wrapper margin to spare (took ${elapsed}ms)`);
  assert.match(drv.piLogText(), /EOF/, "pi saw the stdin EOF — the orderly shutdown request");
  assert.ok(!drv.piLogText().includes("SIGTERM"), "pi is EOF-shutdown, not signal-killed");
  rmSync(dir, { recursive: true, force: true });
});

test("teardown: pi ignoring EOF gets the SIGKILL backstop inside the bound (A1.3)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { FAKE_PI_HOLD_EOF: "1", CHIEF_RPC_PI_TEARDOWN_MS: "400" });
  await drv.waitReady();
  const start = Date.now();
  drv.child.kill("SIGTERM");
  const { code } = await waitExit(drv.child, 8000);
  const elapsed = Date.now() - start;
  assert.equal(code, 137, "the SIGKILL backstop yields pi's kill status");
  assert.ok(elapsed >= 380 && elapsed < 3000, `backstop fired at the bound (took ${elapsed}ms)`);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("natural death: pi exiting on its own ends the driver with pi's status (A1.4.6)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir);
  await drv.waitReady();
  const c = connectClient(drv.socket);
  await delay(100);
  c.send({ id: "boom", type: "crash" });
  const { code } = await waitExit(drv.child);
  assert.equal(code, 3, "pi's death propagates as the driver's exit status");
  rmSync(dir, { recursive: true, force: true });
});

function runVerb(dir, args, extraEnv = {}) {
  const socket = join(dir, "drv.sock");
  const { fakePiPath, piLog } = writeFixture(dir);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [DRIVER, ...args], {
      env: {
        ...process.env,
        CHIEF_RPC_SOCKET: socket,
        CHIEF_RPC_PI_CMD: process.execPath,
        CHIEF_RPC_PI_ARGS: fakePiPath,
        FAKE_PI_LOG: piLog,
        ...extraEnv,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.once("exit", (code) => resolve({ code, out, err, piLogText: () => readFileSync(piLog, "utf8") }));
  });
}

test("prompt verb: accepted → events stream → agent_settled → reply text returned (A1.6 #2)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { FAKE_PI_ASSISTANT_TEXT: "crew-smoke-ok" });
  await drv.waitReady();
  const r = await runVerb(dir, ["prompt", "Say the smoke word"], { FAKE_PI_ASSISTANT_TEXT: "crew-smoke-ok" });
  assert.equal(r.code, 0, `prompt verb exit 0; stderr: ${r.err}`);
  assert.match(r.out, /"command":"prompt"/);
  assert.match(r.out, /"disposition":"started"/);
  assert.match(r.out, /--- chief reply ---/);
  assert.match(r.out, /crew-smoke-ok/);
  assert.match(r.piLogText(), /get_last_assistant_text/, "the reply is fetched over the protocol, not scraped from events");
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("prompt verb: disposition handled — no settle wait, exit 0 (rpc.md contract)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { FAKE_PI_DISPOSITION: "handled" });
  await drv.waitReady();
  const r = await runVerb(dir, ["prompt", "any"], { FAKE_PI_DISPOSITION: "handled" });
  assert.equal(r.code, 0);
  assert.match(r.out, /"disposition":"handled"/);
  assert.doesNotMatch(r.out, /chief reply/, "no run started — no reply fetch, no stale reply");
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("prompt verb: rejected prompt exits 1 with the error visible", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { FAKE_PI_REJECT_PROMPT: "1" });
  await drv.waitReady();
  const r = await runVerb(dir, ["prompt", "will be rejected"], { FAKE_PI_REJECT_PROMPT: "1" });
  assert.equal(r.code, 1);
  assert.match(r.out, /"success":false/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("prompt verb: timeout exits 2 and leaves the run unattended — never hangs the verb", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir, { CHIEF_PROMPT_TIMEOUT_MS: "300", FAKE_PI_HANG_RUN: "1" });
  await drv.waitReady();
  const start = Date.now();
  const r = await runVerb(dir, ["prompt", "slow run"], { CHIEF_PROMPT_TIMEOUT_MS: "300", FAKE_PI_HANG_RUN: "1" });
  const elapsed = Date.now() - start;
  assert.equal(r.code, 2);
  assert.ok(elapsed < 2000, `the verb must not hang past its timeout (took ${elapsed}ms)`);
  assert.match(r.err, /timed out/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("client verb: raw pipe bridging — frames in, records out (the chief.sh rpc surface)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir);
  await drv.waitReady();
  const r = await new Promise((resolve) => {
    const child = spawn(process.execPath, [DRIVER, "client"], {
      env: { ...process.env, CHIEF_RPC_SOCKET: drv.socket },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.once("exit", (code) => resolve({ code, out, err }));
    child.stdin.write('{"id":"via-client","type":"get_state"}\n');
    endAfterReply(child, () => out, /"id":"via-client"/);
  });
  assert.equal(r.code, 0, `client verb stderr: ${r.err}`);
  assert.match(r.out, /"id":"via-client"/);
  assert.match(r.out, /"command":"get_state"/);
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("stdin EOF from a client verb is a disconnect, not pi's shutdown (A1.4.1, the printf one-liner shape)", async () => {
  const dir = tmpRoot();
  const drv = startDriver(dir);
  await drv.waitReady();
  const oneShot = async (id) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [DRIVER, "client"], {
        env: { ...process.env, CHIEF_RPC_SOCKET: drv.socket },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.once("exit", (code, signal) => resolve({ code, signal, out, err }));
      child.stdin.write(`{"id":"${id}","type":"get_state"}\n`);
      endAfterReply(child, () => out, new RegExp(`"id":"${id}"`));
    });
  const first = await oneShot("one-shot");
  assert.match(
    first.out,
    /"id":"one-shot"/,
    `the one-shot frame is answered (exit ${first.code}, signal ${first.signal}, stdout ${JSON.stringify(first.out)}, stderr ${JSON.stringify(first.err)}) — empty stdout with a signal means the client was torn down before its reply arrived, empty stdout with code 1 means it could not reach the socket`,
  );
  const second = await oneShot("still-alive");
  assert.match(second.out, /"id":"still-alive"/, `pi outlived the first client's EOF (exit ${second.code}, signal ${second.signal}, stderr ${JSON.stringify(second.err)})`);
  assert.ok(!drv.piLogText().includes("EOF"), "the driver never relayed a client EOF to pi");
  drv.stop();
  rmSync(dir, { recursive: true, force: true });
});

function fakeMandateProxy({ proposals = [], helloOk = true } = {}) {
  const hellos = [];
  const resolves = [];
  let pendingCalls = 0;
  const clients = new Set();
  const server = net.createServer((client) => {
    clients.add(client);
    client.once("close", () => clients.delete(client));
    client.on("error", () => {});
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const frame = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (frame.method === "broker.hello") {
          hellos.push(frame);
          client.write(`${JSON.stringify(helloOk ? { id: frame.id, result: { ok: true, role: "driver" } } : { id: frame.id, error: { code: "unauthorized" } })}\n`);
        } else if (frame.method === "chief.mandate.pending") {
          pendingCalls += 1;
          client.write(`${JSON.stringify({ id: frame.id, result: { ok: true, ledger_ok: true, proposals: pendingCalls === 1 ? proposals : [] } })}\n`);
        } else if (frame.method === "chief.mandate.resolve") {
          resolves.push(frame);
          client.write(`${JSON.stringify({ id: frame.id, result: { ok: true, decision: frame.params?.decision, mandate_id: "mandate-x" } })}\n`);
        }
      }
    });
  });
  return new Promise((res) => {
    server.listen(0, "127.0.0.1", () => res({
      port: server.address().port,
      hellos,
      resolves,
      close: () => {
        for (const client of clients) client.destroy();
        server.close();
      },
    }));
  });
}

const ADOPT_PROPOSAL = {
  proposal_id: "prop-adopt-1",
  pane_id: "pane-9",
  path: "/sessions/adopt.jsonl",
  scope: ["prompt", "read"],
  facts: { workspace: "ws", tab: "tab-7", pid: 4242, argv: ["/usr/local/bin/pi", "--session", "/sessions/adopt.jsonl"] },
  status: "pending",
  proposed_at: "2026-11-02T18:00:00.000Z",
};

const mandateEnv = (proxy, over = {}) => ({
  CHIEF_PROXY_HOST: "127.0.0.1",
  CHIEF_PROXY_PORT: String(proxy.port),
  CHIEF_DRIVER_TOKEN: "d".repeat(32),
  CHIEF_ADOPTION_SLA_MS: "5000",
  CHIEF_ADOPTION_POLL_MS: "100",
  ...over,
});

async function waitForCondition(fn, ms = 4000, what = "condition") {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const v = fn();
    if (v) return v;
    await delay(40);
  }
  throw new Error(`${what} never became true`);
}

test("mandate channel: a pending proposal is offered to attached clients with verified facts, and the answer resolves at the proxy", async () => {
  const dir = tmpRoot();
  const proxy = await fakeMandateProxy({ proposals: [ADOPT_PROPOSAL] });
  const drv = startDriver(dir, mandateEnv(proxy));
  try {
    await drv.waitReady();
    const c = connectClient(drv.socket);
    const offer = await c.waitFor((r) => r.type === "extension_ui_request" && String(r.id).startsWith("adopt:"), 4000);
    assert.match(offer.params.message, /prop-adopt-1/);
    assert.match(offer.params.message, /\/sessions\/adopt\.jsonl/);
    assert.equal(offer.params.facts.workspace, "ws");
    assert.ok(!drv.driverOut().includes("adopt:"), "the offer rides client sockets, not the docker-logs sink");
    c.send({ type: "extension_ui_response", id: offer.id, value: true });
    await waitForCondition(() => proxy.resolves.length === 1, 4000, "proxy resolve");
    const params = proxy.resolves[0].params;
    assert.equal(params.decision, "grant");
    assert.equal(params.proposal_id, "prop-adopt-1");
    assert.equal(params.request_id, offer.id);
    assert.ok(params.dialog_id.startsWith("dlg-"));
    assert.ok(params.response_id.startsWith("ans-"));
    assert.match(drv.driverErr(), /adoption grant accepted for prop-adopt-1/);
  } finally {
    drv.stop();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mandate channel: a dialog that times out with a client attached resolves deny, never adopt", async () => {
  const dir = tmpRoot();
  const proxy = await fakeMandateProxy({ proposals: [ADOPT_PROPOSAL] });
  const drv = startDriver(dir, mandateEnv(proxy, { CHIEF_ADOPTION_SLA_MS: "300" }));
  try {
    await drv.waitReady();
    const c = connectClient(drv.socket);
    const offer = await c.waitFor((r) => r.type === "extension_ui_request" && String(r.id).startsWith("adopt:"), 4000);
    await waitForCondition(() => proxy.resolves.length === 1, 4000, "sla deny resolve");
    assert.equal(proxy.resolves[0].params.decision, "deny");
    const cancelled = await c.waitFor((r) => r.type === "extension_ui_response" && r.id === offer.id && r.cancelled === true, 2000);
    assert.ok(cancelled, "the client's dialog is cancelled with the deny");
  } finally {
    drv.stop();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mandate channel: zero clients attached — nothing is offered, nothing resolves", async () => {
  const dir = tmpRoot();
  const proxy = await fakeMandateProxy({ proposals: [ADOPT_PROPOSAL] });
  const drv = startDriver(dir, mandateEnv(proxy, { CHIEF_ADOPTION_POLL_MS: "60" }));
  try {
    await drv.waitReady();
    await delay(700);
    assert.equal(proxy.resolves.length, 0, "no resolve without an offer");
    assert.ok(!drv.driverOut().includes("adopt:"), "no offer reaches the docker-logs sink unattended");
    assert.ok(drv.driverErr().includes("mandate channel ready"), "the channel itself came up");
  } finally {
    drv.stop();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mandate channel: the last client detaching withdraws a live offer without resolving it", async () => {
  const dir = tmpRoot();
  const proxy = await fakeMandateProxy({ proposals: [ADOPT_PROPOSAL] });
  const drv = startDriver(dir, mandateEnv(proxy, { CHIEF_ADOPTION_SLA_MS: "400" }));
  try {
    await drv.waitReady();
    const c = connectClient(drv.socket);
    await c.waitFor((r) => r.type === "extension_ui_request" && String(r.id).startsWith("adopt:"), 4000);
    c.sock.destroy();
    await delay(900);
    assert.equal(proxy.resolves.length, 0, "a withdrawn offer is not resolved deny — it stays pending at the proxy");
    assert.match(drv.driverErr(), /withdrawn \(no client attached\)/);
  } finally {
    drv.stop();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("adoption marker: a pi confirm carrying the exact marker rides the adoption SLA, and its answer resolves the same pending record and still answers pi", async () => {
  const dir = tmpRoot();
  const proxy = await fakeMandateProxy({ proposals: [ADOPT_PROPOSAL] });
  const drv = startDriver(dir, mandateEnv(proxy, {
    CHIEF_DIALOG_SLA_MS: "200",
    FAKE_PI_MARKER_DIALOG: "dlg-marker",
    FAKE_PI_MARKER_PATH: "/sessions/adopt.jsonl",
  }));
  try {
    await drv.waitReady();
    const c = connectClient(drv.socket);
    const marker = await c.waitFor((r) => r.type === "extension_ui_request" && r.id === "dlg-marker", 4000);
    assert.match(marker.message, /chief\.adopt\.request:\/sessions\/adopt\.jsonl/);
    await delay(400);
    assert.ok(!drv.piLogText().includes('"cancelled":true'), "the marker dialog outlived the 200ms ordinary SLA — the adoption SLA applies");
    c.send({ type: "extension_ui_response", id: "dlg-marker", value: true });
    await waitForCondition(() => proxy.resolves.length === 1, 4000, "marker resolve");
    const params = proxy.resolves[0].params;
    assert.equal(params.decision, "grant");
    assert.equal(params.proposal_id, "prop-adopt-1");
    assert.equal(params.request_id, "dlg-marker");
    const answered = await waitForPiResponse(drv.piLogText, "dlg-marker", 4000);
    assert.ok(!answered.cancelled, "pi's own dialog is answered normally alongside the adoption resolve");
  } finally {
    drv.stop();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mandate channel: a refused hello disables mandate features without a reconnect storm", async () => {
  const dir = tmpRoot();
  const proxy = await fakeMandateProxy({ helloOk: false });
  const drv = startDriver(dir, mandateEnv(proxy, { CHIEF_ADOPTION_POLL_MS: "60" }));
  try {
    await drv.waitReady();
    await delay(900);
    assert.equal(proxy.hellos.length, 1, "one hello, no reconnect loop against a proxy that refuses the token");
    assert.match(drv.driverErr(), /hello refused/);
  } finally {
    drv.stop();
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("adoption helper purity: marker parsing, offer records, and decision mapping are exact", () => {
  assert.equal(parseAdoptionMarker("adopt me chief.adopt.request:/s/a.jsonl now"), "/s/a.jsonl");
  assert.equal(parseAdoptionMarker("no marker here"), null);
  assert.equal(parseAdoptionMarker("chief.adopt.request:"), null);
  assert.equal(ADOPTION_MARKER, "chief.adopt.request:");
  const rec = offerDialogRecord(ADOPT_PROPOSAL, "adopt:prop-adopt-1");
  assert.equal(rec.type, "extension_ui_request");
  assert.equal(rec.method, "confirm");
  assert.equal(rec.id, "adopt:prop-adopt-1");
  assert.equal(adoptionDecisionFromResponse({ type: "extension_ui_response", id: "x", value: true }), "grant");
  assert.equal(adoptionDecisionFromResponse({ type: "extension_ui_response", id: "x", value: "yes" }), "grant");
  assert.equal(adoptionDecisionFromResponse({ type: "extension_ui_response", id: "x", value: false }), "deny");
  assert.equal(adoptionDecisionFromResponse({ type: "extension_ui_response", id: "x", cancelled: true }), "deny");
  assert.equal(adoptionDecisionFromResponse({ type: "extension_ui_response", id: "x", value: "banana" }), "deny");
  assert.equal(adoptionDecisionFromResponse({ type: "other" }), null);
});
