import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  AUDIT_SEGMENT_LINES,
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_MAX_FRAMES_PER_CONNECTION,
  FEED_METHOD,
  HELLO_METHOD,
  chiefAuditVerify,
  chiefProbe,
  generateToken,
} from "../bin/lib/chief-proxy.mjs";

const PROXY_MODULE = resolve(import.meta.dirname, "..", "bin", "lib", "chief-proxy.mjs");
const DEFAULT_FRAMES = 20000;
const CONNECT_TIMEOUT_MS = 10000;
const REPLY_TIMEOUT_MS = 30000;
const LISTEN_TIMEOUT_MS = 15000;
const EXIT_TIMEOUT_MS = 10000;
const RECONNECT_ATTEMPTS = 100;
const RECONNECT_DELAY_MS = 25;
const RSS_SAMPLE_MS = 250;

const usage = (msg = "") => {
  if (msg) process.stderr.write(`chiefsoak: ${msg}\n`);
  process.stderr.write(
    `usage: node test/chiefsoak.mjs [--workers N] [--frames N] [--out PATH]\n` +
    `  --workers N  recycling workers, clamped to the proxy's connection cap (default ${DEFAULT_MAX_CONNECTIONS})\n` +
    `  --frames N   volume target of client frames (default ${DEFAULT_FRAMES}); the run ends when it is reached\n` +
    `  --out PATH   machine-readable numbers file (default tmp/chief-soak-numbers.json)\n`,
  );
  return msg ? 2 : 0;
};

function parseArgs(argv) {
  const opts = { workers: DEFAULT_MAX_CONNECTIONS, frames: DEFAULT_FRAMES, out: "", workersClamped: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = (name) => {
      i += 1;
      const v = argv[i];
      if (v === undefined) process.exit(usage(`${name} needs a value`));
      return v;
    };
    if (a === "--help" || a === "-h") process.exit(usage());
    else if (a === "--workers") {
      const n = Number(val("--workers"));
      if (!Number.isInteger(n) || n < 1) process.exit(usage(`--workers must be a positive integer, got "${argv[i]}"`));
      opts.workersClamped = n > DEFAULT_MAX_CONNECTIONS;
      opts.workers = Math.min(n, DEFAULT_MAX_CONNECTIONS);
    } else if (a === "--frames") {
      const n = Number(val("--frames"));
      if (!Number.isInteger(n) || n < 1) process.exit(usage(`--frames must be a positive integer, got "${argv[i]}"`));
      opts.frames = n;
    } else if (a === "--out") opts.out = val("--out");
    else process.exit(usage(`unknown argument "${a}"`));
  }
  opts.out = opts.out || join(process.cwd(), "tmp", "chief-soak-numbers.json");
  return opts;
}

function fail(invariant, detail) {
  const e = new Error(detail);
  e.invariant = invariant;
  return e;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(promise, ms, invariant, detail) {
  let t;
  const guard = new Promise((res, rej) => {
    t = setTimeout(() => rej(fail(invariant, `${detail} (waited ${ms}ms)`)), ms);
    t.unref?.();
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(t));
}

function fakeUpstream(socketPath) {
  let received = 0;
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        received += 1;
        client.write(`${JSON.stringify({ id: JSON.parse(line).id, result: { ok: true } })}\n`);
      }
    });
    client.on("error", () => {});
  });
  return new Promise((res, rej) => {
    server.once("error", rej);
    server.listen(socketPath, () => res({
      path: socketPath,
      get received() {
        return received;
      },
      close: () => {
        server.close();
        server.closeAllConnections?.();
        try {
          rmSync(socketPath);
        } catch {
        }
      },
    }));
  });
}

function makeClient(port, tag, state) {
  const sock = net.createConnection({ host: "127.0.0.1", port });
  sock.setTimeout(CONNECT_TIMEOUT_MS);
  let buf = "";
  const replies = [];
  let closedBeforeReply = false;
  let waiter = null;
  const pump = () => {
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        throw fail("zero dropped frames", `${tag}: unparseable reply line`);
      }
      replies.push(msg);
      if (waiter) {
        const w = waiter;
        waiter = null;
        w();
      }
    }
  };
  sock.on("data", (d) => {
    buf += d.toString();
    try {
      pump();
    } catch (e) {
      state.failures.push(e);
      sock.destroy();
    }
  });
  sock.on("timeout", () => sock.destroy());
  sock.on("error", () => {});
  sock.once("close", () => {
    if (waiter) {
      closedBeforeReply = true;
      const w = waiter;
      waiter = null;
      w();
    }
  });
  const nextReply = (invariant, detail) => {
    if (replies.length > 0) return Promise.resolve();
    return new Promise((res, rej) => {
      const t = setTimeout(() => {
        waiter = null;
        rej(fail(invariant, `${detail} — no reply within ${REPLY_TIMEOUT_MS}ms`));
      }, REPLY_TIMEOUT_MS);
      t.unref?.();
      waiter = () => {
        clearTimeout(t);
        if (state.failures.length > 0) rej(state.failures[0]);
        else if (replies.length > 0) res();
        else rej(fail(invariant, `${detail} — connection closed with no reply`));
      };
    });
  };
  return {
    sock,
    get closedBeforeReply() {
      return closedBeforeReply;
    },
    destroy() {
      sock.destroy();
    },
    async hello(token) {
      sock.write(`${JSON.stringify({ id: "hello", method: HELLO_METHOD, params: { token } })}\n`);
      await withTimeout(nextReply("authenticated hello", `${tag}: no hello reply`), REPLY_TIMEOUT_MS + 1000, "authenticated hello", `${tag}: hello reply stalled`);
      const r = replies.shift();
      if (r.error) throw fail("authenticated hello", `${tag}: hello refused (${r.error.code})`);
      if (r.result?.ok !== true) throw fail("authenticated hello", `${tag}: hello reply not ok`);
    },
    async request(id, method, params) {
      const before = replies.length;
      if (before > 0) throw fail("zero dropped frames", `${tag}: unsolicited reply before ${id}`);
      sock.write(`${JSON.stringify({ id, method, params })}\n`);
      await withTimeout(nextReply("zero dropped frames", `${tag}: no reply for ${id}`), REPLY_TIMEOUT_MS + 1000, "zero dropped frames", `${tag}: reply for ${id} stalled`);
      const r = replies.shift();
      if (r.id !== id) throw fail("zero dropped frames", `${tag}: reply id ${r.id} does not answer ${id}`);
      return r;
    },
  };
}

async function connectAuthed(port, token, tag, state) {
  for (let attempt = 1; attempt <= RECONNECT_ATTEMPTS; attempt++) {
    state.churn += 1;
    const c = makeClient(port, `${tag}#a${attempt}`, state);
    const outcome = await Promise.race([
      withTimeout(c.hello(token), CONNECT_TIMEOUT_MS, "connection churn", `${tag}: connect stalled`).then(() => "ok"),
      new Promise((res) => c.sock.once("close", () => res("closed"))),
    ]);
    if (outcome === "ok") return c;
    if (outcome === "closed" && c.closedBeforeReply) {
      c.destroy();
      state.refusedRecycles += 1;
      await sleep(RECONNECT_DELAY_MS);
      continue;
    }
    if (outcome === "closed") throw fail("authenticated hello", `${tag}: connection closed during hello`);
    c.destroy();
  }
  throw fail("connection churn", `${tag}: no connection slot became available in ${RECONNECT_ATTEMPTS} attempts — the proxy is refusing connections it should admit`);
}

function rssSampler(pid) {
  const peak = { kb: 0, samples: 0 };
  const readOnce = () => {
    try {
      const m = readFileSync(`/proc/${pid}/status`, "utf8").match(/^VmRSS:\s+(\d+) kB/m);
      if (m) {
        peak.kb = Math.max(peak.kb, Number(m[1]));
        peak.samples += 1;
        return;
      }
    } catch {
    }
    try {
      const v = Number.parseInt(spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim() ?? "", 10);
      if (Number.isFinite(v) && v > 0) {
        peak.kb = Math.max(peak.kb, v);
        peak.samples += 1;
      }
    } catch {
    }
  };
  const timer = setInterval(readOnce, RSS_SAMPLE_MS);
  timer.unref?.();
  return {
    peak,
    stop() {
      clearInterval(timer);
    },
  };
}

async function runWorkers(opts, port, token, state) {
  const cap = DEFAULT_MAX_FRAMES_PER_CONNECTION;
  const framePlan = (i) => {
    const b = i % 50;
    if (b < 47) return "pane.report_agent";
    if (b === 47) return "pane.report_metadata";
    if (b === 48) return "pane.report_agent_session";
    return FEED_METHOD;
  };
  const worker = async (w) => {
    let conn = 0;
    while (state.sent < opts.frames) {
      conn += 1;
      const n = Math.min(cap, opts.frames - state.sent);
      state.sent += n;
      const c = await connectAuthed(port, token, `w${w}c${conn}`, state);
      state.hellos += 1;
      try {
        for (let i = 0; i < n; i++) {
          const method = framePlan(i);
          const id = `w${w}c${conn}f${i}`;
          if (method === FEED_METHOD) {
            state.feeds += 1;
            await c.request(id, FEED_METHOD, {});
          } else {
            state.reports += 1;
            await c.request(id, method, { pane_id: `chief-crew-soak-w${w}`, agent: "pi", state: "working" });
          }
          state.replied += 1;
        }
      } finally {
        c.destroy();
      }
    }
  };
  await Promise.all(Array.from({ length: opts.workers }, (_, w) => worker(w)));
  if (state.failures.length > 0) throw state.failures[0];
}

function readAuditLines(path) {
  if (!existsSync(path)) return null;
  return readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function verifyAudit(auditPath, state, forwarded) {
  const PROBE_LINES = 2;
  const expected = 2 + state.hellos + forwarded + state.feeds + PROBE_LINES;
  const rotations = Math.floor((expected - 1) / AUDIT_SEGMENT_LINES);
  const expectedMainLines = expected - rotations * AUDIT_SEGMENT_LINES;
  const segPath = `${auditPath}.1`;
  const segExists = existsSync(segPath);
  if (segExists !== rotations >= 1) {
    throw fail(
      "audit rotation",
      `the kept-previous segment ${segPath} ${segExists ? "exists" : "is missing"} but ${rotations} rotation(s) were due after ${expected} audit lines`,
    );
  }
  const seg = segExists ? readAuditLines(segPath) : [];
  const main = readAuditLines(auditPath);
  if (segExists) {
    if (seg.length !== AUDIT_SEGMENT_LINES) throw fail("audit rotation", `the rotated segment holds ${seg.length} lines, expected a full ${AUDIT_SEGMENT_LINES}`);
    if (seg[seg.length - 1].seq !== AUDIT_SEGMENT_LINES) throw fail("audit rotation", `the rotated segment's last seq is ${seg[seg.length - 1].seq}, expected ${AUDIT_SEGMENT_LINES}`);
  }
  if (main.length !== expectedMainLines) {
    throw fail("audit arithmetic", `live segment holds ${main.length} lines, expected ${expectedMainLines} — total written (${expected} = 2 lifecycle + ${state.hellos} worker hellos + ${forwarded} report-class + ${state.feeds} feed pulls + ${PROBE_LINES} probe lines) does not match the log state`);
  }
  const walk = (lines, label) => {
    let prev = 0;
    for (const l of lines) {
      if (l.seq !== prev + 1) throw fail("audit seq continuity", `${label}: seq went ${prev} -> ${l.seq}`);
      prev = l.seq;
      if (l.decision !== "ALLOW") throw fail("audit arithmetic", `${label}: unexpected ${l.decision} line (${l.action_class}) — the soak must produce zero DENYs`);
      if (!/^(auth:hello|report-class:pane\.[a-z_]+|universe-feed:pull|lifecycle\.proxy-(start|stop))$/.test(l.action_class)) {
        throw fail("audit arithmetic", `${label}: audit class outside the soak's surface: ${l.action_class}`);
      }
    }
  };
  walk(seg, "rotated segment");
  walk(main, "live segment");
  if (main[main.length - 1].action_class !== "lifecycle.proxy-stop") {
    throw fail("audit arithmetic", `the last audit line is ${main[main.length - 1].action_class}, expected lifecycle.proxy-stop`);
  }
  const v = chiefAuditVerify(auditPath);
  if (v.ok !== true) throw fail("audit seq continuity", `chiefAuditVerify: ${v.reason}`);
  return { expected, rotations, mainLines: main.length, segLines: seg.length };
}

function writeNumbers(path, numbers) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(numbers, null, 2)}\n`);
}

const fmt = (v) => String(v);
const table = (rows) => {
  const w = Math.max(...rows.map(([k]) => k.length));
  for (const [k, v] of rows) process.stdout.write(`${k.padEnd(w)}  ${v}\n`);
};

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const numbers = {
    ok: false,
    workers: opts.workers,
    workersClamped: opts.workersClamped,
    frames: opts.frames,
    framesPerConnection: DEFAULT_MAX_FRAMES_PER_CONNECTION,
    connectionCap: DEFAULT_MAX_CONNECTIONS,
    forwarded: 0,
    feeds: 0,
    hellos: 0,
    churn: 0,
    refusedRecycles: 0,
    wallMs: 0,
    framesPerSec: 0,
    auditLines: 0,
    rotations: 0,
    peakRssKb: null,
    rssSamples: 0,
    probeMs: null,
    out: opts.out,
  };
  const state = { sent: 0, hellos: 0, feeds: 0, reports: 0, replied: 0, churn: 0, refusedRecycles: 0, failures: [] };
  const dir = mkdtempSync(join(tmpdir(), "chiefsoak-"));
  const auditPath = join(dir, "chief-audit.log");
  const sessionsDir = join(dir, "pi-sessions");
  let upstream = null;
  let child = null;
  let sampler = null;
  try {
    mkdirSync(sessionsDir);
    writeFileSync(join(sessionsDir, "soak-session.jsonl"), Array.from({ length: 60 }, (_, i) => `${i}:${"x".repeat(180)}`).join("\n") + "\n");
    upstream = await fakeUpstream(join(dir, "fake.sock"));
    const token = generateToken();
    child = spawn(process.execPath, [PROXY_MODULE], {
      env: {
        ...process.env,
        CHIEF_SOCKET_PATH: upstream.path,
        CHIEF_AUDIT_PATH: auditPath,
        CHIEF_TOKEN: token,
        CHIEF_CENSUS_CMD: "printf '[]'",
        CHIEF_SESSIONS_DIR: sessionsDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const head = [];
    let listenMatch = null;
    let stderrTail = [];
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      for (const line of d.split("\n")) {
        if (!line.trim()) continue;
        if (head.length < 50) head.push(line);
        const m = line.match(/^listening on (\S+):(\d+) /);
        if (m) listenMatch = m;
      }
    });
    child.stderr.on("data", (d) => {
      stderrTail = [...stderrTail, ...d.split("\n").filter((l) => l.trim())].slice(-20);
    });
    const exited = new Promise((res) => child.once("exit", (code, signal) => res({ code, signal })));
    const listenAt = Date.now() + LISTEN_TIMEOUT_MS;
    let m = null;
    while (Date.now() < listenAt && !m) {
      m = listenMatch;
      if (m) break;
      const exit = await Promise.race([exited, sleep(25).then(() => null)]);
      if (exit) {
        throw fail("proxy start", `the proxy child exited during startup (code ${exit.code}, signal ${exit.signal}); log: ${[...head, ...stderrTail].slice(-5).join(" | ")}`);
      }
    }
    if (!m) throw fail("proxy start", `no listening line within ${LISTEN_TIMEOUT_MS}ms; log: ${head.slice(0, 5).join(" | ")}`);
    const port = Number(m[2]);
    sampler = rssSampler(child.pid);
    const t0 = Date.now();
    await runWorkers(opts, port, token, state);
    const wallMs = Date.now() - t0;
    sampler.stop();
    if (state.replied !== opts.frames) throw fail("zero dropped frames", `${state.replied} replies for ${opts.frames} requests`);
    if (upstream.received !== state.reports) throw fail("zero dropped frames", `the fake upstream received ${upstream.received} frames, expected exactly the ${state.reports} report-class forwards`);
    const probe = await withTimeout(
      chiefProbe({ port, token, slaMs: 3000 }),
      REPLY_TIMEOUT_MS,
      "channel probe",
      "the final chiefProbe never returned",
    );
    if (!probe.ok) throw fail("channel probe", `final probe not ok (${probe.error})`);
    child.kill("SIGTERM");
    const exit = await withTimeout(exited, EXIT_TIMEOUT_MS, "graceful stop", "the proxy child ignored SIGTERM");
    if (exit.signal || exit.code !== 0) throw fail("graceful stop", `SIGTERM produced exit code ${exit.code}, signal ${exit.signal} — expected a graceful exit 0`);
    numbers.hellos = state.hellos;
    numbers.churn = state.churn;
    numbers.refusedRecycles = state.refusedRecycles;
    numbers.forwarded = state.reports;
    numbers.feeds = state.feeds;
    numbers.wallMs = wallMs;
    const audit = verifyAudit(auditPath, state, state.reports);
    numbers.ok = true;
    numbers.framesPerSec = Number((opts.frames / (wallMs / 1000)).toFixed(1));
    numbers.auditLines = audit.expected;
    numbers.rotations = audit.rotations;
    numbers.peakRssKb = sampler.peak.samples > 0 ? sampler.peak.kb : null;
    numbers.rssSamples = sampler.peak.samples;
    numbers.probeMs = probe.ms;
    writeNumbers(opts.out, numbers);
    process.stdout.write(`chief-proxy soak — ${opts.frames} frames, ${opts.workers} worker(s)${opts.workersClamped ? ` (clamped to the connection cap ${DEFAULT_MAX_CONNECTIONS})` : ""}, ${DEFAULT_MAX_FRAMES_PER_CONNECTION} frames/connection\n`);
    table([
      ["client frames", fmt(opts.frames)],
      ["  report-class forwarded upstream", fmt(state.reports)],
      ["  chief.feed pulls served", fmt(state.feeds)],
      ["authenticated connections", fmt(state.hellos)],
      ["connection churn (attempts)", fmt(state.churn)],
      ["  recycled-connection refusals retried", fmt(state.refusedRecycles)],
      ["wall time", `${(wallMs / 1000).toFixed(1)} s`],
      ["throughput", `${numbers.framesPerSec} frames/s`],
      ["audit lines written", fmt(audit.expected)],
      ["audit rotations", `${audit.rotations} (segment ${AUDIT_SEGMENT_LINES} lines, .1 kept full)`],
      ["peak proxy RSS (sampled)", sampler.peak.samples > 0 ? `${(sampler.peak.kb / 1024).toFixed(1)} MiB over ${sampler.peak.samples} samples` : "sampling unavailable"],
      ["final channel probe", `ok in ${probe.ms} ms`],
      ["numbers file", opts.out],
      ["invariants", "all held"],
      ["result", "PASS"],
    ]);
    return 0;
  } catch (e) {
    const invariant = e.invariant ?? "soak run";
    numbers.error = `${invariant}: ${e.message}`;
    try {
      writeNumbers(opts.out, numbers);
    } catch {
    }
    process.stdout.write(`chief-proxy soak — FAILED\n`);
    process.stdout.write(`FAIL: ${invariant} — ${e.message}\n`);
    process.stdout.write(`numbers file: ${opts.out}\n`);
    return 1;
  } finally {
    if (sampler) sampler.stop();
    if (child && child.exitCode === null && !child.killed) {
      child.kill("SIGKILL");
    }
    if (upstream) upstream.close();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  }
}

process.exit(await main());
