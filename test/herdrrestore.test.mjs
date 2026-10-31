// Seam: the restore leg of the secure two-way Herdr channel (spec
// docs/specs/secure-herdr-channel.md §4, build ticket #66). The broker ships
// as .sandcastle/herdr-broker.mjs — this suite drives the REAL shipped bytes:
// the pure argv/mapping functions against the template, and the live server
// over a loopback socket with a fake herdr.sock upstream, asserting WHEN the
// broker reports resume_argv + agent_session_path (herdr's pane-hold rule
// means nothing may flow before an accepted state report) and WHAT it reports
// (dual-path mapping: HOST-side session ref, in-container --session inside a
// sh -c wrapper carrying docker start/exec + the echo fallback).
//
// Primary-source pins baked into these tests (herdr v0.9.3):
//   - validate_resume_argv: ≤64 args, ≤8 KiB, no control chars, no
//     apostrophes, first element a plain PATH command name (src/agent_resume.rs);
//   - restore is TYPED into the pane shell with per-element POSIX quoting
//     (src/app/agent_resume.rs shell_command_from_argv) — so the sh -c
//     wrapper survives and §4.2's bare-argv retreat is unnecessary, but any
//     script riding inside must stay apostrophe-free;
//   - pane.report_agent_session is seq-gated per source (src/app/api/
//     panes.rs report_is_newer before apply; a stale-seq frame is dropped
//     with an Ok ack) — the broker writes each frame at socket-creation
//     time so a claim and its write are one synchronous block.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const TPL = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "herdr-broker.mjs.tpl");
const LIVE_MODULE = resolve(import.meta.dirname, "..", ".sandcastle", "herdr-broker.mjs");
const TPL_TUI_MTS = resolve(import.meta.dirname, "..", "bin", "lib", "tpl", "tui.mts.tpl");
const LIVE_TUI = resolve(import.meta.dirname, "..", ".sandcastle", "tui.mts");

const PANE = "pane-test";
const SOURCE = "custom:pi-colima";
const AGENT = "pi";
const CONTAINER = "0123456789abcdef0123456789abcdef01234567";

function shippedModule(dir) {
  const p = join(dir, "herdr-broker.mjs");
  writeFileSync(p, readFileSync(TPL, "utf8"));
  return p;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeUpstream(sockPath) {
  const seen = [];
  const server = net.createServer((client) => {
    let buf = "";
    client.on("data", (d) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        seen.push(JSON.parse(line));
        client.write(`${JSON.stringify({ id: JSON.parse(line).id, result: { ok: true } })}\n`);
      }
    });
    client.on("error", () => {});
  });
  return new Promise((resolveUp) => {
    server.listen(sockPath, () => resolveUp({ server, seen }));
  });
}

// Wait until pred(frames) holds or the deadline passes; returns the matching
// frames (findall) so tests assert on content after the await.
async function awaitFrames(seen, pred, { timeoutMs = 10000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hits = seen.filter(pred);
    if (hits.length > 0) return hits;
    await sleep(20);
  }
  return [];
}

async function startBroker(mod, { hostDir, overrides = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  const logLines = [];
  const sessionsDir = join(dir, "repo", ".sandcastle", "pi-sessions");
  mkdirSync(sessionsDir, { recursive: true });
  const containerIdPath = join(dir, "sandbox-id");
  if (hostDir !== undefined) writeFileSync(containerIdPath, `${hostDir}\n`);
  const broker = await mod.startHerdrBroker({
    socketPath: sockPath,
    paneId: PANE,
    dialHost: "192.168.5.2",
    sessionsDir,
    containerIdPath,
    term: "xterm-256color",
    colorterm: "truecolor",
    sessionPollMs: 30,
    log: (line) => logLines.push(line),
    ...overrides,
  });
  assert.ok(broker, "broker must start with a socket path and a pane id");
  return { broker, upstream, logLines, dir, sockPath, sessionsDir, containerIdPath, cleanup: () => upstream.server.close() };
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
const isSessionFrame = (f) => f.method === "pane.report_agent_session";

// Drive the fork's transport: hello + one accepted state report over a real
// loopback connection; resolves once both lines are written. Resuming on the
// fixed timer alone was a flake (#229): under a loaded runner the timer could
// fire before "connect", skipping the writes entirely — the caller's
// awaitFrames poll is what waits for the broker's reaction, not this.
async function connectAndReport(ctx) {
  const sock = net.createConnection({ host: "127.0.0.1", port: ctx.broker.port });
  await new Promise((res, rej) => {
    sock.on("connect", () => {
      sock.write(`${JSON.stringify(hello(ctx.broker.token))}\n`);
      sock.write(`${JSON.stringify(report({ state: "working", seq: Date.now() * 1000 }))}\n`);
      res();
    });
    sock.on("error", rej);
  });
  return sock;
}

// ---------------------------------------------------------------------------
// PART A — pure functions (test/herdrrestore.test.mjs spec §4.2/§4.4)
// ---------------------------------------------------------------------------

test("shipped module exists live, byte-identical to the installer template", () => {
  assert.equal(readFileSync(LIVE_MODULE, "utf8"), readFileSync(TPL, "utf8"), "live .sandcastle/herdr-broker.mjs must stay byte-identical to the template");
});

test("§4.2 argv: sh -c wrapper, docker start → exec -it with baked TERM/COLORTERM → pi --session, echo fallback, admissible", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(shippedModule(dir));
    const r = mod.buildResumeArgv({
      containerId: CONTAINER,
      containerPath: "/home/agent/workspace/.sandcastle/pi-sessions/abc123.jsonl",
      term: "xterm-256color",
      colorterm: "truecolor",
    });
    assert.ok(r.ok, `builder must accept the canonical shape: ${r.reason}`);
    assert.equal(r.argv[0], "sh");
    assert.equal(r.argv[1], "-c");
    assert.equal(r.argv.length, 3, "the script rides as ONE argv element (typed per-element into the pane shell)");
    const script = r.argv[2];
    assert.match(script, new RegExp(`^docker start ${CONTAINER} >/dev/null 2>&1; `), "docker start first, idempotent, silently");
    assert.match(
      script,
      new RegExp(`docker exec -it -e TERM=xterm-256color -e COLORTERM=truecolor ${CONTAINER} pi --session /home/agent/workspace/.sandcastle/pi-sessions/abc123\\.jsonl `),
      "exec -it with baked env, pi on the IN-CONTAINER path",
    );
    assert.match(script, / \|\| echo "re-run bin\/tui\.sh to restore the interactive session"$/, "the echo fallback ends the script");
    assert.ok(!script.includes("'"), "the script must stay apostrophe-free (herdr's per-element quoting is rejected on apostrophes)");
    assert.ok(!/[\u0000-\u001f\u007f]/.test(script), "no control characters");
    assert.equal(mod.resumeArgvRejection(r.argv), null, "the builder's own output must pass the herdr mirror of validate_resume_argv");
    assert.ok(r.argv.reduce((n, a) => n + a.length, 0) <= 8192, "under the 8 KiB budget");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.2 unsafe TERM/COLORTERM values are dropped (container defaults apply), never widened into the script", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(shippedModule(dir));
    const base = { containerId: CONTAINER, containerPath: "/home/agent/workspace/.sandcastle/pi-sessions/a.jsonl" };
    const dropped = mod.buildResumeArgv({ ...base, term: "x'; rm -rf /#", colorterm: undefined });
    assert.ok(dropped.ok, "dropping an unsafe value must not fail the build");
    assert.ok(!dropped.argv[2].includes("-e "), "unsafe TERM + absent COLORTERM → no -e flags at all");
    const partial = mod.buildResumeArgv({ ...base, term: "xterm-256color", colorterm: "bad value" });
    assert.ok(partial.ok);
    assert.match(partial.argv[2], /-e TERM=xterm-256color /);
    assert.ok(!partial.argv[2].includes("COLORTERM"), "a value with a space cannot ride a -e flag");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.2 loud failures: bad container id, relative path, apostrophed path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(shippedModule(dir));
    const base = { containerPath: "/home/agent/workspace/.sandcastle/pi-sessions/a.jsonl", term: "xterm", colorterm: "truecolor" };
    for (const id of ["", "12345678901", "XYZ456789012", "0123456789ab; rm -rf /", undefined, `${CONTAINER}-extra`]) {
      const r = mod.buildResumeArgv({ ...base, containerId: id });
      assert.equal(r.ok, false, `container id ${JSON.stringify(id)} must fail loudly`);
      assert.match(r.reason, /docker id/, `reason names the container id: ${r.reason}`);
    }
    const rel = mod.buildResumeArgv({ ...base, containerId: CONTAINER, containerPath: "relative/a.jsonl" });
    assert.equal(rel.ok, false);
    assert.match(rel.reason, /absolute/);
    const apos = mod.buildResumeArgv({ ...base, containerId: CONTAINER, containerPath: "/x/ybob.jsonl'" });
    assert.equal(apos.ok, false);
    assert.match(apos.reason, /apostrophe/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.2 admissibility mirror: herdr's validate_resume_argv rules, each with its own reason", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(shippedModule(dir));
    const reject = (argv, pattern) => {
      const why = mod.resumeArgvRejection(argv);
      assert.match(String(why), pattern, `expected rejection for ${JSON.stringify(argv)?.slice(0, 80)}`);
    };
    reject([], /not be empty/);
    reject(["/bin/sh", "-c", "x"], /plain command name, not a path/, "first element must be a PATH command");
    reject(["-sh", "-c", "x"], /plain command name/);
    reject(["sh", "-c", "it's broken"], /apostrophes/);
    reject(["sh", "-c", "bad\nline"], /control characters/);
    reject(["sh", "-c", "x", ...Array.from({ length: 62 }, (_, i) => `a${i}`)], /at most 64 arguments/);
    reject(["sh", "-c", "x".repeat(8193)], /at most 8192 bytes/);
    assert.equal(mod.resumeArgvRejection(["sh", "-c", "docker start abc"]), null, "admissible argv → null");
    assert.equal(mod.resumeArgvRejection(["pi"]), null, "single plain command is admissible");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.4 dual-path mapping: host ref for the metadata, in-container path for the argv", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(shippedModule(dir));
    assert.equal(mod.CONTAINER_SESSION_DIR, "/home/agent/workspace/.sandcastle/pi-sessions", "fixed by the scaffold's PI_CODING_AGENT_SESSION_DIR + bind mount");
    const m = mod.sessionPaths({ hostSessionsDir: "/Users/mac/proj/.sandcastle/pi-sessions", sessionId: "abc123.jsonl" });
    assert.ok(m.ok);
    assert.equal(m.hostPath, "/Users/mac/proj/.sandcastle/pi-sessions/abc123.jsonl", "agent_session_path stays HOST-side (staleness checks run on the host)");
    assert.equal(m.containerPath, "/home/agent/workspace/.sandcastle/pi-sessions/abc123.jsonl", "the argv's --session stays container-side");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.4 prefix assertion: the bind-mount twin check and its refusal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(shippedModule(dir));
    assert.equal(mod.sessionPrefixHolds("/x/.sandcastle/pi-sessions"), true);
    assert.equal(mod.sessionPrefixHolds("/home/agent/workspace/.sandcastle/pi-sessions"), true, "the in-container dir itself trivially holds");
    assert.equal(mod.sessionPrefixHolds("/tmp/somewhere-else", "/home/agent/workspace/.sandcastle/pi-sessions"), false);
    assert.equal(mod.sessionPrefixHolds("/Users/mac/proj/.sandcastle/pi-sessions-old"), false, "the twin must be a real path-tail match, not a prefix of characters");
    const refused = mod.sessionPaths({ hostSessionsDir: "/tmp/elsewhere", sessionId: "a.jsonl" });
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /prefix rewrite does not hold/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.4 unsafe session file names are refused (the basename lands in a host-typed command)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  try {
    const mod = await import(shippedModule(dir));
    const host = "/Users/mac/proj/.sandcastle/pi-sessions";
    for (const id of ["a/b.jsonl", "../escape.jsonl", "notes.txt", ".hidden.jsonl", "", "a'.jsonl", "a\nb.jsonl"]) {
      const m = mod.sessionPaths({ hostSessionsDir: host, sessionId: id });
      assert.equal(m.ok, false, `session name ${JSON.stringify(id)} must be refused`);
      assert.match(m.reason, /unsafe session file name/);
    }
    assert.ok(mod.sessionPaths({ hostSessionsDir: host, sessionId: "9f01b2c3-us-4d5e-6f7a-8b9c0d1e2f3a.jsonl" }).ok, "pi's dashed ids pass");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// PART B — live wiring over a loopback socket with a fake herdr.sock upstream
// ---------------------------------------------------------------------------

test("§4.3 session metadata flows AFTER the first accepted state report, host-path ref + sh -c argv", async () => {
  const modDir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const mod = await import(shippedModule(modDir));
  const ctx = await startBroker(mod, { hostDir: CONTAINER });
  try {
    writeFileSync(join(ctx.sessionsDir, "first.jsonl"), "{}\n");
    const sock = await connectAndReport(ctx);
    const [meta] = await awaitFrames(ctx.upstream.seen, isSessionFrame);
    assert.ok(meta, "a pane.report_agent_session must reach upstream");
    assert.equal(meta.params.pane_id, PANE, "pane forced to the TUI's pane");
    assert.equal(meta.params.source, SOURCE);
    assert.equal(meta.params.agent, AGENT);
    assert.equal(typeof meta.params.seq, "number", "seq rewritten at forward time");
    assert.ok(meta.params.agent_session_path.startsWith(ctx.sessionsDir), `agent_session_path is the HOST-side ref (got ${meta.params.agent_session_path})`);
    assert.match(meta.params.agent_session_path, /first\.jsonl$/, "the newest session file is the one mapped");
    assert.equal(meta.params.resume_argv[0], "sh");
    assert.equal(meta.params.resume_argv[1], "-c");
    assert.match(meta.params.resume_argv[2], new RegExp(`docker exec -it -e TERM=xterm-256color -e COLORTERM=truecolor ${CONTAINER}`), "the container id made it into the argv");
    assert.match(meta.params.resume_argv[2], /pi --session \/home\/agent\/workspace\/\.sandcastle\/pi-sessions\/first\.jsonl/, "the argv carries the IN-CONTAINER path");
    assert.match(ctx.logLines.join("\n"), /RESUME session reported/, "the audit log records the report");
    sock.destroy();
  } finally {
    ctx.broker?.stop?.();
    ctx.cleanup();
    rmSync(ctx.dir, { recursive: true, force: true });
    rmSync(modDir, { recursive: true, force: true });
  }
});

test("§4.3 ordering: nothing before the pane is held, refresh on a newer session file", async () => {
  const modDir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const mod = await import(shippedModule(modDir));
  const ctx = await startBroker(mod, { hostDir: CONTAINER });
  try {
    writeFileSync(join(ctx.sessionsDir, "first.jsonl"), "{}\n");
    // Poll ticks run, but without an accepted state report nothing may flow.
    await sleep(250);
    assert.equal(ctx.upstream.seen.filter(isSessionFrame).length, 0, "no metadata before an accepted state report (herdr's resume_not_accepted rule)");
    const sock = await connectAndReport(ctx);
    const [held] = await awaitFrames(ctx.upstream.seen, isSessionFrame);
    assert.ok(held, "after the state report the metadata flows");
    sock.destroy();

    // A new session file (a restored pi starting fresh inside the container)
    // must be observed and refreshed — with the NEW path, against the same
    // per-source seq stream.
    writeFileSync(join(ctx.sessionsDir, "second.jsonl"), "{}\n");
    utimesSync(join(ctx.sessionsDir, "first.jsonl"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    const [refreshed] = await awaitFrames(
      ctx.upstream.seen,
      (f) => isSessionFrame(f) && f.params.agent_session_path.endsWith("second.jsonl"),
      { timeoutMs: 3000 },
    );
    assert.ok(refreshed, "a newer session file triggers a refresh report");
    assert.match(ctx.logLines.join("\n"), /RESUME session observed: second\.jsonl/, "observation is logged");
  } finally {
    ctx.broker?.stop?.();
    ctx.cleanup();
    rmSync(ctx.dir, { recursive: true, force: true });
    rmSync(modDir, { recursive: true, force: true });
  }
});

test("§4.4 degraded: missing sandbox id defers with a log line, then heals when the hook writes it", async () => {
  const modDir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const mod = await import(shippedModule(modDir));
  const ctx = await startBroker(mod, { hostDir: undefined });
  try {
    writeFileSync(join(ctx.sessionsDir, "first.jsonl"), "{}\n");
    const sock = await connectAndReport(ctx);
    await sleep(300);
    assert.equal(ctx.upstream.seen.filter(isSessionFrame).length, 0, "no container id → no host-typed docker target → no metadata");
    assert.match(ctx.logLines.join("\n"), /RESUME DEGRADED: sandbox id file missing\/invalid/, "the degrade is loud");
    // The hook writes the id (at container start, before pi can report) — the
    // pending report must land on the next poll without any nudge.
    writeFileSync(ctx.containerIdPath, `${CONTAINER}\n`);
    const [healed] = await awaitFrames(ctx.upstream.seen, isSessionFrame, { timeoutMs: 3000 });
    assert.ok(healed, "the leg self-heals once the id exists (pending, not failed)");
    sock.destroy();
  } finally {
    ctx.broker?.stop?.();
    ctx.cleanup();
    rmSync(ctx.dir, { recursive: true, force: true });
    rmSync(modDir, { recursive: true, force: true });
  }
});

test("§4.4 degraded: a broken prefix rewrite disables the leg at startup, log line, relay unaffected", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrrestore-"))));
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  const logLines = [];
  const foreignSessionsDir = join(dir, "elsewhere");
  mkdirSync(foreignSessionsDir, { recursive: true });
  writeFileSync(join(foreignSessionsDir, "first.jsonl"), "{}\n");
  try {
    const broker = await mod.startHerdrBroker({
      socketPath: sockPath,
      paneId: PANE,
      sessionsDir: foreignSessionsDir,
      containerIdPath: join(dir, "sandbox-id"),
      sessionPollMs: 30,
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
    await new Promise((res) => {
      sock.on("connect", () => {
        sock.write(`${JSON.stringify(hello(broker.token))}\n`);
        sock.write(`${JSON.stringify(report({ state: "working", seq: Date.now() * 1000 }))}\n`);
      });
      sock.on("error", () => {});
      sock.on("data", () => res());
      setTimeout(res, 1500);
    });
    await sleep(250);
    assert.equal(upstream.seen.filter(isSessionFrame).length, 0, "no metadata when the prefix rewrite cannot hold");
    assert.ok(upstream.seen.some((f) => f.method === "pane.report_agent"), "the state relay itself is unaffected");
    assert.match(logLines.join("\n"), /RESUME DEGRADED: session prefix rewrite does not hold/, "startup degrade is loud");
    sock.destroy();
    broker.stop();
  } finally {
    upstream.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("§4.5 posture: the resume leg is off without metadata (herdr restores a plain shell), never a crash", async () => {
  const mod = await import(shippedModule(mkdtempSync(join(tmpdir(), "herdrrestore-"))));
  const dir = mkdtempSync(join(tmpdir(), "herdrrestore-"));
  const sockPath = join(dir, "herdr.sock");
  const upstream = await fakeUpstream(sockPath);
  const logLines = [];
  try {
    const broker = await mod.startHerdrBroker({
      socketPath: sockPath,
      paneId: PANE,
      log: (l) => logLines.push(l),
    });
    assert.ok(broker);
    const sock = net.createConnection({ host: "127.0.0.1", port: broker.port });
    await new Promise((res) => {
      sock.on("connect", () => {
        sock.write(`${JSON.stringify(hello(broker.token))}\n`);
        sock.write(`${JSON.stringify(report({ state: "working", seq: Date.now() * 1000 }))}\n`);
      });
      sock.on("error", () => {});
      sock.on("data", () => res());
      setTimeout(res, 1500);
    });
    await sleep(200);
    assert.equal(upstream.seen.filter(isSessionFrame).length, 0);
    assert.ok(upstream.seen.some((f) => f.method === "pane.report_agent"));
    assert.match(logLines.join("\n"), /RESUME OFF: no session\/container metadata configured/, "the off posture is declared, not silent");
    sock.destroy();
    broker.stop();
  } finally {
    upstream.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Wiring: the generated TUI owns the inputs (hook + options)
// ---------------------------------------------------------------------------

const RUN_SOURCES = [["tui.mts template", () => readFileSync(TPL_TUI_MTS, "utf8")], ["live tui.mts", () => readFileSync(LIVE_TUI, "utf8")]];

test("§4 wiring: tui.mts feeds the broker the host session dir, the sandbox-id path, and baked TERM/COLORTERM", () => {
  for (const [name, src] of RUN_SOURCES) {
    const text = src();
    assert.match(text, /sessionsDir: sessionsDir\(\)/, `${name}: host-side session dir comes from the scaffold module`);
    assert.match(text, /containerIdPath: join\(dirname\(fileURLToPath\(import\.meta\.url\)\), "sandbox-id"\)/, `${name}: the id file lives on the bind mount next to the wrapper`);
    assert.match(text, /term: process\.env\.TERM/, `${name}: TERM mirrors the container env exactly`);
    assert.match(text, /colorterm: process\.env\.COLORTERM/, `${name}: COLORTERM mirrors the container env exactly`);
    assert.ok(!text.includes("herdrBroker: UndefinedVariable"), "sanity");
  }
});

test("§4 wiring: the onSandboxReady hook publishes the container's docker id (its hostname) before pi can load", () => {
  for (const [name, src] of RUN_SOURCES) {
    const text = src();
    // The command string is assembled with + concatenation across lines; the
    // write must be the last gating statement and stay exit-clean ("true").
    assert.match(
      text,
      /hostname > \/home\/agent\/workspace\/\.sandcastle\/sandbox-id 2>\/dev\/null; " \+\s*"true",/,
      `${name}: the hook writes the docker id to the bind mount and stays exit-clean`,
    );
  }
});
