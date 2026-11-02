#!/usr/bin/env node
import net from "node:net";
import { spawn } from "node:child_process";
import { chmodSync, realpathSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_SOCKET_PATH = "/tmp/chief-rpc.sock";
export const DEFAULT_DIALOG_SLA_MS = 30000;
export const DEFAULT_PROMPT_TIMEOUT_MS = 600000;
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;
export const CLIENT_OUT_CAP_BYTES = 8 * 1024 * 1024;
export const SINK_SPILL_CAP_BYTES = 16 * 1024 * 1024;
export const PI_TEARDOWN_MS = 4500;
export const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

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
  let pi = null;
  let piInboxPaused = false;
  let sinkSaturated = false;
  let sinkSpillBytes = 0;
  let sinkDropped = 0;
  const sinkSpill = [];
  let server = null;
  let shuttingDown = false;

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

  const cancelDialog = (id, reason) => {
    const entry = pendingDialogs.get(id);
    if (entry && entry.timer) clearTimeout(entry.timer);
    pendingDialogs.delete(id);
    piWrite(Buffer.from(`${JSON.stringify({ type: "extension_ui_response", id, cancelled: true })}\n`, "utf8"));
    driverLog(`dialog ${id} cancelled (${reason})`);
  };

  const answerDialog = (id) => {
    const entry = pendingDialogs.get(id);
    if (!entry) return false;
    if (entry.timer) clearTimeout(entry.timer);
    pendingDialogs.delete(id);
    driverLog(`dialog ${id} answered by a client`);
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
    const deadline = dialogDeadlineMs(record, sla);
    const timer = setTimeout(() => cancelDialog(id, `SLA expired after ${deadline}ms`), deadline);
    pendingDialogs.set(id, { timer });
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
    if (record.type === "extension_ui_response") {
      if (answerDialog(record.id)) {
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
      }
    });
    driverLog(`client ${label} attached (attached: ${clients.size})`);
  };

  const finish = (code, signal) => {
    try {
      unlinkSync(path);
    } catch {}
    for (const client of clients.values()) client.socket.end();
    const status = code ?? (signal ? signalExitCode(signal) : 1);
    driverLog(`driver exiting with pi's status: ${status}`);
    setTimeout(() => process.exit(status), 200);
  };

  const shutdown = (piCode, piSignal) => {
    if (shuttingDown) return;
    shuttingDown = true;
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
  driverLog(`serving pi rpc on ${path} (dialog SLA ${sla}ms)`);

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
    socket.pipe(process.stdout);
  });
  socket.on("close", () => process.exit(0));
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
