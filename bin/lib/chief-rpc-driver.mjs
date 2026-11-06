#!/usr/bin/env node
import net from "node:net";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { chmodSync, realpathSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_SOCKET_PATH = "/tmp/chief-rpc.sock";
export const DEFAULT_DIALOG_SLA_MS = 30000;
export const DEFAULT_PROMPT_TIMEOUT_MS = 600000;
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;
export const CLIENT_OUT_CAP_BYTES = 8 * 1024 * 1024;
export const SINK_SPILL_CAP_BYTES = 16 * 1024 * 1024;
export const PI_TEARDOWN_MS = 3500;
export const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);
export const ADOPTION_MARKER = "chief.adopt.request:";
export const DEFAULT_ADOPTION_SLA_MS = 300000;
export const DEFAULT_ADOPTION_POLL_MS = 5000;
export const MANDATE_PENDING_METHOD = "chief.mandate.pending";
export const MANDATE_RESOLVE_METHOD = "chief.mandate.resolve";

const LF = Buffer.from("\n", "utf8");

export function envInt(value, fallback) {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function dialogDeadlineMs(request, slaMs) {
  const declared = request && typeof request.timeout === "number" && request.timeout > 0 ? request.timeout : Infinity;
  return Math.min(declared, slaMs);
}

export function createLineReader(onLine, { maxBytes = MAX_FRAME_BYTES, onOverflow } = {}) {
  let buf = Buffer.alloc(0);
  return {
    push(chunk) {
      buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk]);
      let nl;
      while ((nl = buf.indexOf(0x0a)) !== -1) {
        let line = buf.subarray(0, nl);
        buf = buf.subarray(nl + 1);
        if (line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, line.length - 1);
        onLine(line);
      }
      if (buf.length > maxBytes) {
        buf = Buffer.alloc(0);
        if (onOverflow) onOverflow();
      }
    },
  };
}

export function recordToJson(line) {
  try {
    return { ok: true, value: JSON.parse(line.toString("utf8")) };
  } catch (error) {
    return { ok: false, error };
  }
}

function driverLog(message) {
  process.stderr.write(`[chief-rpc-driver] ${message}\n`);
}

export function socketPath() {
  return process.env.CHIEF_RPC_SOCKET || DEFAULT_SOCKET_PATH;
}

export function dialogSlaMs() {
  return envInt(process.env.CHIEF_DIALOG_SLA_MS, DEFAULT_DIALOG_SLA_MS);
}

export function adoptionSlaMs() {
  return envInt(process.env.CHIEF_ADOPTION_SLA_MS, DEFAULT_ADOPTION_SLA_MS);
}

export function adoptionPollMs() {
  return envInt(process.env.CHIEF_ADOPTION_POLL_MS, DEFAULT_ADOPTION_POLL_MS);
}

export function parseAdoptionMarker(text) {
  if (typeof text !== "string") return null;
  const at = text.indexOf(ADOPTION_MARKER);
  if (at === -1) return null;
  const rest = text.slice(at + ADOPTION_MARKER.length).trim();
  const hit = rest.match(/^[^\s"]+/);
  return hit ? hit[0] : null;
}

export function offerDialogRecord(proposal, dialogId) {
  const facts = proposal?.facts ?? {};
  return {
    type: "extension_ui_request",
    id: dialogId,
    method: "confirm",
    params: {
      title: "Grant command authority to the Chief?",
      message: [
        `proposal ${proposal?.proposal_id ?? "?"} for pane ${proposal?.pane_id ?? "?"}`,
        `session: ${proposal?.path ?? "?"}`,
        `workspace/tab: ${facts.workspace ?? "?"} / ${facts.tab ?? "?"}`,
        `foreground: ${(facts.argv ?? []).join(" ") || "?"} (pid ${facts.pid ?? "?"})`,
        `scope requested: ${(proposal?.scope ?? []).join(", ") || "?"}`,
      ].join("\n"),
      facts,
    },
  };
}

export function adoptionDecisionFromResponse(record) {
  if (!record || record.type !== "extension_ui_response") return null;
  if (record.cancelled === true) return "deny";
  const v = record.value ?? record.choice;
  if (v === true || v === "yes" || v === "grant" || v === "approve") return "grant";
  if (v === false || typeof v === "string" || v === null || v === undefined) return "deny";
  return "deny";
}

export function promptTimeoutMs() {
  return envInt(process.env.CHIEF_PROMPT_TIMEOUT_MS, DEFAULT_PROMPT_TIMEOUT_MS);
}

export function piArgv(env = process.env) {
  const cmd = env.CHIEF_RPC_PI_CMD || "pi";
  const args = (env.CHIEF_RPC_PI_ARGS ?? "--mode rpc").split(" ").filter(Boolean);
  return [cmd, args];
}

function signalExitCode(signal) {
  const map = { SIGKILL: 137, SIGTERM: 143, SIGINT: 130 };
  return map[signal] ?? 1;
}

function serve() {
  process.on("SIGTERM", () => shutdown());
  process.on("SIGINT", () => shutdown());
  const path = socketPath();
  const sla = dialogSlaMs();
  const teardownMs = envInt(process.env.CHIEF_RPC_PI_TEARDOWN_MS, PI_TEARDOWN_MS);
  const clients = new Map();
  const pendingDialogs = new Map();
  const pendingOffers = new Map();
  const pendingByPath = new Map();
  let pi = null;
  let piInboxPaused = false;
  let sinkSaturated = false;
  let sinkSpillBytes = 0;
  let sinkDropped = 0;
  const sinkSpill = [];
  let server = null;
  let shuttingDown = false;

  const proxyHost = process.env.CHIEF_PROXY_HOST || "";
  const proxyPort = envInt(process.env.CHIEF_PROXY_PORT, 0);
  const driverToken = process.env.CHIEF_DRIVER_TOKEN || "";
  const adoptionSla = adoptionSlaMs();
  const pollEvery = adoptionPollMs();
  const mandateEnabled = Boolean(proxyHost) && proxyPort > 0 && driverToken.length > 0;
  let mandateSock = null;
  let mandateReady = false;
  let mandateSeq = 0;
  let mandateBackoffMs = 1000;
  let mandateReconnectTimer = null;
  let mandatePollTimer = null;
  const mandateWaiters = new Map();

  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") driverLog(`could not clear a stale socket at ${path}: ${error.message}`);
  }

  const sinkWrite = (line) => {
    if (sinkSaturated) {
      if (sinkSpillBytes + line.length > SINK_SPILL_CAP_BYTES) {
        sinkDropped += 1;
        if (sinkDropped === 1 || sinkDropped % 100 === 0) {
          driverLog(`log sink saturated — dropped ${sinkDropped} records so far (dockerd is not draining the driver's stdout)`);
        }
        return;
      }
      sinkSpill.push(line);
      sinkSpillBytes += line.length;
      return;
    }
    if (process.stdout.write(line)) return;
    sinkSaturated = true;
    process.stdout.once("drain", () => {
      sinkSaturated = false;
      while (sinkSpill.length > 0 && !sinkSaturated) {
        const held = sinkSpill.shift();
        sinkSpillBytes -= held.length;
        if (!process.stdout.write(held)) {
          sinkSaturated = true;
        }
      }
    });
  };

  const broadcast = (line) => {
    sinkWrite(line);
    for (const client of clients.values()) {
      if (client.queue.length > 0 || !client.socket.write(line)) {
        client.queue.push(line);
        client.queuedBytes += line.length;
        if (client.queuedBytes > CLIENT_OUT_CAP_BYTES) {
          driverLog(`client ${client.label} exceeded the outbound bound (${CLIENT_OUT_CAP_BYTES} bytes) — disconnecting the slow reader`);
          client.socket.destroy();
        }
      }
    }
  };

  const pauseClients = () => {
    for (const client of clients.values()) {
      if (!client.halfClosed) client.socket.pause();
    }
  };

  const resumeClients = () => {
    for (const client of clients.values()) {
      if (!client.halfClosed) client.socket.resume();
    }
  };

  const piWrite = (line) => {
    if (!pi || pi.stdin.destroyed) return;
    if (pi.stdin.write(line)) return;
    piInboxPaused = true;
    pauseClients();
    pi.stdin.once("drain", () => {
      piInboxPaused = false;
      resumeClients();
    });
  };

  const sendToClientsOnly = (record) => {
    const line = Buffer.from(`${JSON.stringify(record)}\n`, "utf8");
    for (const client of clients.values()) {
      if (client.queue.length === 0 && client.socket.write(line)) continue;
      client.queue.push(line);
      client.queuedBytes += line.length;
      if (client.queuedBytes > CLIENT_OUT_CAP_BYTES) {
        driverLog(`client ${client.label} exceeded the outbound bound (${CLIENT_OUT_CAP_BYTES} bytes) — disconnecting the slow reader`);
        client.socket.destroy();
      }
    }
  };

  const mandateRequest = (method, params = {}) => {
    if (!mandateReady || !mandateSock) return Promise.reject(new Error("mandate channel is down"));
    mandateSeq += 1;
    const id = `m${mandateSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        mandateWaiters.delete(id);
        reject(new Error(`${method} timed out`));
      }, 10000);
      mandateWaiters.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      mandateSock.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  };

  const resolveProposal = (proposalId, decision, dialogId, requestId, responseId) =>
    mandateRequest(MANDATE_RESOLVE_METHOD, {
      proposal_id: proposalId,
      decision,
      dialog_id: dialogId,
      request_id: requestId,
      response_id: responseId,
    })
      .then((resp) => {
        if (resp?.result?.ok) driverLog(`adoption ${decision} accepted for ${proposalId} (mandate ${resp.result.mandate_id ?? "-"})`);
        else driverLog(`adoption ${decision} refused for ${proposalId}: ${resp?.error?.code ?? resp?.result?.code ?? "unknown"}`);
      })
      .catch((e) => driverLog(`adoption ${decision} could not be reported for ${proposalId}: ${e.message}`));

  const withdrawOffer = (dialogId, reason) => {
    const entry = pendingOffers.get(dialogId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingOffers.delete(dialogId);
    driverLog(`adoption offer ${dialogId} withdrawn (${reason})`);
  };

  const offerProposal = (proposal) => {
    if (clients.size === 0 || !proposal?.proposal_id) return;
    const dialogId = `adopt:${proposal.proposal_id}`;
    if (pendingOffers.has(dialogId)) return;
    const dialogId_ = `dlg-${proposal.proposal_id}`;
    sendToClientsOnly(offerDialogRecord(proposal, dialogId));
    const timer = setTimeout(() => {
      if (!pendingOffers.has(dialogId)) return;
      pendingOffers.delete(dialogId);
      sendToClientsOnly({ type: "extension_ui_response", id: dialogId, cancelled: true });
      driverLog(`adoption dialog ${dialogId} timed out with a client attached — resolving deny`);
      resolveProposal(proposal.proposal_id, "deny", dialogId_, dialogId, `sla-${dialogId}`);
    }, adoptionSla);
    pendingOffers.set(dialogId, { proposal, timer, dialog_id: dialogId_ });
    driverLog(`adoption offer ${dialogId} raised to ${clients.size} client(s) (SLA ${adoptionSla}ms)`);
  };

  const pollPending = async () => {
    if (!mandateReady || clients.size === 0) return;
    let resp;
    try {
      resp = await mandateRequest(MANDATE_PENDING_METHOD, {});
    } catch (e) {
      driverLog(`mandate poll failed: ${e.message}`);
      return;
    }
    const proposals = Array.isArray(resp?.result?.proposals) ? resp.result.proposals : [];
    for (const p of proposals) {
      if (p?.path) pendingByPath.set(p.path, p);
    }
    for (const p of proposals) offerProposal(p);
  };

  const mandateConnect = () => {
    if (mandateSock || shuttingDown) return;
    const sock = net.connect({ host: proxyHost, port: proxyPort });
    mandateSock = sock;
    const reader = createLineReader(
      (line) => {
        const parsed = recordToJson(line);
        if (!parsed.ok) return;
        const record = parsed.value;
        if (record.id === "hello") {
          if (record.error) {
            driverLog(`mandate channel hello refused (${record.error.code ?? "?"}) — mandate features disabled`);
            sock.destroy();
            return;
          }
          mandateReady = true;
          mandateBackoffMs = 1000;
          driverLog("mandate channel ready (driver role)");
          pollPending();
          return;
        }
        const waiter = mandateWaiters.get(record.id);
        if (waiter) {
          mandateWaiters.delete(record.id);
          waiter.resolve(record);
        }
      },
      { onOverflow: () => driverLog("mandate channel sent an unframed overflow — dropped") },
    );
    sock.on("connect", () => {
      sock.write(`${JSON.stringify({ id: "hello", method: "broker.hello", params: { token: driverToken } })}\n`);
    });
    sock.on("data", (chunk) => reader.push(chunk));
    sock.on("error", (e) => driverLog(`mandate channel error: ${e.message}`));
    sock.on("close", () => {
      mandateSock = null;
      const wasReady = mandateReady;
      mandateReady = false;
      for (const w of mandateWaiters.values()) w.reject(new Error("mandate channel closed"));
      mandateWaiters.clear();
      if (wasReady) driverLog("mandate channel lost — reconnecting");
      if (!shuttingDown) {
        mandateReconnectTimer = setTimeout(() => {
          mandateBackoffMs = Math.min(mandateBackoffMs * 2, 30000);
          mandateConnect();
        }, mandateBackoffMs);
      }
    });
  };

  const startMandateChannel = () => {
    if (!mandateEnabled) return;
    driverLog(`mandate channel enabled (proxy ${proxyHost}:${proxyPort})`);
    mandateConnect();
    mandatePollTimer = setInterval(() => pollPending(), pollEvery);
    if (mandatePollTimer.unref) mandatePollTimer.unref();
  };

  const cancelDialog = (id, reason) => {
    const entry = pendingDialogs.get(id);
    if (entry && entry.timer) clearTimeout(entry.timer);
    pendingDialogs.delete(id);
    piWrite(Buffer.from(`${JSON.stringify({ type: "extension_ui_response", id, cancelled: true })}\n`, "utf8"));
    driverLog(`dialog ${id} cancelled (${reason})`);
  };

  const answerDialog = (id, record) => {
    const entry = pendingDialogs.get(id);
    if (!entry) return false;
    if (entry.timer) clearTimeout(entry.timer);
    pendingDialogs.delete(id);
    driverLog(`dialog ${id} answered by a client`);
    if (entry.markerPath) {
      const decision = adoptionDecisionFromResponse(record);
      const proposal = pendingByPath.get(entry.markerPath);
      const responseId = `ans-${createHash("sha256").update(JSON.stringify(record ?? {})).digest("hex").slice(0, 32)}`;
      if (proposal && decision) {
        driverLog(`adoption marker dialog ${id} resolves pending proposal ${proposal.proposal_id}: ${decision}`);
        resolveProposal(proposal.proposal_id, decision, id, record?.id ?? id, responseId);
      } else {
        driverLog(`adoption marker dialog ${id} answered (${decision ?? "unintelligible"}) with ${proposal ? "a" : "no"} pending proposal for ${entry.markerPath} — no adoption recorded`);
      }
    }
    return true;
  };

  const trackDialog = (record) => {
    const id = record.id;
    if (typeof id !== "string" || id.length === 0) {
      driverLog(`dialog request without an id — cannot track or cancel: ${JSON.stringify(record).slice(0, 200)}`);
      return;
    }
    if (clients.size === 0) {
      cancelDialog(id, "no client attached");
      return;
    }
    const markerPath = parseAdoptionMarker(record.params?.message ?? record.message ?? record.params?.text ?? "");
    const deadline = markerPath ? adoptionSla : dialogDeadlineMs(record, sla);
    const timer = setTimeout(() => cancelDialog(id, `SLA expired after ${deadline}ms`), deadline);
    pendingDialogs.set(id, { timer, markerPath });
    if (markerPath) {
      const known = pendingByPath.has(markerPath);
      driverLog(`adoption marker dialog ${id} for ${markerPath} — adoption SLA ${deadline}ms, pending proposal ${known ? "found" : "absent"}`);
    }
  };

  const piStdout = createLineReader(
    (line) => {
      const parsed = recordToJson(line);
      if (!parsed.ok) {
        driverLog(`defect: non-JSON record on pi stdout: ${line.toString("utf8").slice(0, 200)}`);
        return;
      }
      broadcast(Buffer.concat([line, LF]));
      if (parsed.value.type === "extension_ui_request" && DIALOG_METHODS.has(parsed.value.method)) {
        trackDialog(parsed.value);
      }
    },
    { onOverflow: () => driverLog(`defect: oversized unframed data on pi stdout (> ${MAX_FRAME_BYTES} bytes) — dropped`) },
  );

  const piStderr = createLineReader(
    (line) => process.stderr.write(`[pi] ${line.toString("utf8")}\n`),
    { onOverflow: () => driverLog("defect: oversized line on pi stderr — dropped") },
  );

  const onClientLine = (client, line) => {
    const parsed = recordToJson(line);
    if (!parsed.ok) {
      const error = `driver: failed to parse client frame: ${parsed.error.message}`;
      client.socket.write(`${JSON.stringify({ type: "response", command: "parse", success: false, error })}\n`);
      return;
    }
    const record = parsed.value;
    if (record.type === "extension_ui_response" && typeof record.id === "string" && record.id.startsWith("adopt:")) {
      const entry = pendingOffers.get(record.id);
      if (!entry) {
        driverLog(`dropped adoption answer for unknown or settled offer ${JSON.stringify(record.id)}`);
        return;
      }
      clearTimeout(entry.timer);
      pendingOffers.delete(record.id);
      const decision = adoptionDecisionFromResponse(record);
      const responseId = `ans-${createHash("sha256").update(line).digest("hex").slice(0, 32)}`;
      driverLog(`adoption offer ${record.id} answered: ${decision ?? "unintelligible → deny"}`);
      resolveProposal(entry.proposal.proposal_id, decision === "grant" ? "grant" : "deny", entry.dialog_id, record.id, responseId);
      return;
    }
    if (record.type === "extension_ui_response") {
      if (answerDialog(record.id, record)) {
        piWrite(Buffer.concat([line, LF]));
      } else {
        driverLog(`dropped extension_ui_response for unknown or settled dialog ${JSON.stringify(record.id ?? null)}`);
      }
      return;
    }
    piWrite(Buffer.concat([line, LF]));
  };

  const flushClient = (client) => {
    let blocked = false;
    while (client.queue.length > 0 && !blocked) {
      const line = client.queue.shift();
      client.queuedBytes -= line.length;
      if (!client.socket.write(line)) blocked = true;
    }
  };

  const onClient = (socket) => {
    const label = `${socket.remoteAddress ?? "local"}:${socket.remotePort ?? "-"}`;
    const client = { socket, label, queue: [], queuedBytes: 0, halfClosed: false };
    clients.set(socket, client);
    const reader = createLineReader(
      (line) => onClientLine(client, line),
      {
        onOverflow: () => {
          driverLog(`client ${label} sent an unframed overflow (> ${MAX_FRAME_BYTES} bytes) — disconnecting`);
          socket.destroy();
        },
      },
    );
    if (piInboxPaused) socket.pause();
    socket.on("data", (chunk) => reader.push(chunk));
    socket.on("end", () => {
      client.halfClosed = true;
      socket.pause();
    });
    socket.on("drain", () => flushClient(client));
    socket.on("error", (error) => driverLog(`client ${label} error: ${error.message}`));
    socket.on("close", () => {
      clients.delete(socket);
      driverLog(`client ${label} detached (attached: ${clients.size})`);
      if (clients.size === 0) {
        for (const id of [...pendingDialogs.keys()]) cancelDialog(id, "no client attached");
        for (const id of [...pendingOffers.keys()]) withdrawOffer(id, "no client attached");
      }
    });
    driverLog(`client ${label} attached (attached: ${clients.size})`);
    pollPending();
  };

  const finish = (code, signal) => {
    try {
      unlinkSync(path);
    } catch {}
    for (const client of clients.values()) client.socket.end();
    const status = code ?? (signal ? signalExitCode(signal) : 1);
    driverLog(`driver exiting with pi's status: ${status}`);
    setTimeout(() => process.exit(status), 300);
  };

  const shutdown = (piCode, piSignal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (mandatePollTimer) clearInterval(mandatePollTimer);
    if (mandateReconnectTimer) clearTimeout(mandateReconnectTimer);
    if (mandateSock) mandateSock.destroy();
    mandateReady = false;
    for (const entry of pendingOffers.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    pendingOffers.clear();
    if (server) server.close();
    for (const client of clients.values()) client.socket.pause();
    for (const entry of pendingDialogs.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    pendingDialogs.clear();
    const piAlive = pi && pi.exitCode === null && pi.signalCode === null;
    if (piCode === undefined && piSignal === undefined && piAlive) {
      pi.stdin.end();
      const backstop = setTimeout(() => {
        driverLog(`pi did not exit within the ${teardownMs}ms teardown bound — SIGKILL backstop`);
        pi.kill("SIGKILL");
      }, teardownMs);
      pi.once("exit", (code, signal) => {
        clearTimeout(backstop);
        finish(code, signal);
      });
      return;
    }
    finish(piCode, piSignal);
  };

  server = net.createServer(onClient);
  server.on("error", (error) => {
    driverLog(`socket server error: ${error.message}`);
    if (pi && pi.exitCode === null && pi.signalCode === null) pi.kill("SIGKILL");
    process.exit(1);
  });
  server.listen(path);
  chmodSync(path, 0o600);
  driverLog(`serving pi rpc on ${path} (dialog SLA ${sla}ms${mandateEnabled ? ", adoption SLA " + adoptionSla + "ms" : ""})`);
  startMandateChannel();

  const [cmd, args] = piArgv();
  pi = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], env: process.env, cwd: process.cwd() });
  pi.on("error", (error) => {
    driverLog(`failed to spawn pi (${cmd} ${args.join(" ")}): ${error.message} — the container cannot serve rpc; failing loudly`);
    process.exit(1);
  });
  pi.stdout.on("data", (chunk) => piStdout.push(chunk));
  pi.stderr.on("data", (chunk) => piStderr.push(chunk));
  pi.on("exit", (code, signal) => shutdown(code, signal));
}

function clientMode() {
  const path = socketPath();
  const socket = net.connect(path);
  socket.on("connect", () => {
    process.stdin.pipe(socket);
    socket.pipe(process.stdout, { end: false });
  });
  socket.on("close", () => {
    const finish = () => process.exit(0);
    process.stdout.write("", finish);
    setTimeout(finish, 2000).unref();
  });
  process.stdout.on("error", () => process.exit(0));
  socket.on("error", (error) => {
    driverLog(`cannot reach the chief rpc driver at ${path}: ${error.message} — is the container up? 'bin/chief.sh status' is the heartbeat.`);
    process.exit(1);
  });
  process.stdin.on("error", () => {});
}

function promptMode(message) {
  const path = socketPath();
  const timeoutMs = promptTimeoutMs();
  const id = `prompt-${process.pid}-${Date.now()}`;
  const replyId = `${id}-reply`;
  let myResponseSeen = false;
  let disposition = null;
  let settledAborted = null;
  let replyAsked = false;
  let done = false;

  const finish = (code, note) => {
    if (done) return;
    done = true;
    if (note) driverLog(note);
    setTimeout(() => process.exit(code), 150);
  };

  if (timeoutMs > 0) {
    setTimeout(() => {
      finish(2, `prompt timed out after ${timeoutMs}ms — the run continues unattended; 'chief.sh logs' keeps the stream`);
    }, timeoutMs);
  }

  const socket = net.connect(path);
  socket.on("connect", () => {
    socket.write(`${JSON.stringify({ id, type: "prompt", message })}\n`);
  });
  const reader = createLineReader((line) => {
    process.stdout.write(line);
    process.stdout.write("\n");
    const parsed = recordToJson(line);
    if (!parsed.ok) return;
    const record = parsed.value;
    if (record.type === "response" && record.id === id) {
      myResponseSeen = true;
      if (!record.success) {
        finish(1, "prompt rejected by pi");
        return;
      }
      disposition = record.data?.disposition ?? null;
      if (disposition === "handled") {
        finish(0, 'disposition "handled" — no run started for this prompt; not waiting for agent_settled');
      }
      return;
    }
    if (record.type === "response" && record.id === replyId) {
      const text = record.success ? (record.data?.text ?? null) : null;
      process.stdout.write(`--- chief reply ---\n${text ?? "(no assistant text)"}\n`);
      finish(settledAborted ? 1 : 0, settledAborted ? "the run settled aborted" : null);
      return;
    }
    if (record.type === "agent_settled" && myResponseSeen && disposition !== "handled" && !replyAsked) {
      settledAborted = record.aborted === true;
      replyAsked = true;
      socket.write(`${JSON.stringify({ id: replyId, type: "get_last_assistant_text" })}\n`);
    }
  });
  socket.on("data", (chunk) => reader.push(chunk));
  socket.on("close", () => finish(1, "driver stream closed before the run settled"));
  socket.on("error", (error) => {
    finish(1, `cannot reach the chief rpc driver at ${path}: ${error.message} — is the container up? 'bin/chief.sh status' is the heartbeat.`);
  });
}

export const VERSION = "1.0.0";

export function main(argv = process.argv.slice(2)) {
  const verb = argv[0] ?? "serve";
  if (verb === "--version" || verb === "-V") {
    process.stdout.write(`chief-rpc ${VERSION} (pi rpc driver; socket ${socketPath()})\n`);
    return 0;
  }
  if (verb === "serve") {
    serve();
    return null;
  }
  if (verb === "client") {
    clientMode();
    return null;
  }
  if (verb === "prompt") {
    const message = argv.slice(1).join(" ");
    if (!message) {
      process.stderr.write("usage: chief-rpc prompt MESSAGE — one-shot prompt; streams records, prints the reply at agent_settled\n");
      return 1;
    }
    promptMode(message);
    return null;
  }
  process.stderr.write(`usage: chief-rpc [serve|client|prompt MESSAGE|--version] — unknown verb '${verb}'\n`);
  return 1;
}

try {
  if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const code = main();
    if (code !== null) process.exit(code);
  }
} catch {}
