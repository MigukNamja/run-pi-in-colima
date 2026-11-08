#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const AFK_STALE_MS_DEFAULT = 30_000;
export const POLL_INTERVAL_MS_DEFAULT = 250;
export const LIVENESS_POLL_MS_MIN = 2_000;
const TAIL_CHUNK_BYTES = 262_144;
const SPAWN_TIMEOUT_MS = 5_000;

const MARKER_RE = /AFK([▶⏸✘✔])\s*#(\d+)/g;
const MARKER_KINDS = {
  "▶": "marker:pick",
  "⏸": "marker:blocked",
  "✘": "marker:failed",
  "✔": "marker:closed",
};
const SANDBOX_ID_RE = /^[0-9a-f]{12,64}$/;
const LAUNCHER_RE = /tsx\s+\S*\.sandcastle[\\/]tui\.mts/;

/**
 * Parse a duration like 30s, 2m, 1500ms, or a bare number of seconds.
 */
export function parseDuration(raw) {
  const m = /^(\d+)(ms|s|m)?$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (m[2] === "ms") return n;
  if (m[2] === "m") return n * 60_000;
  return n * 1_000;
}

function readTextMaybe(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readJsonMaybe(file) {
  const text = readTextMaybe(file);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function statMaybe(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

function newestEntry(dir, predicate) {
  let best = null;
  let bestMtime = -1;
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const st = statMaybe(join(dir, entry));
    if (!st || !predicate(entry, st)) continue;
    if (st.mtimeMs > bestMtime) {
      best = entry;
      bestMtime = st.mtimeMs;
    }
  }
  return best;
}

function spawnFailed(res) {
  return res === null || Boolean(res.error && res.error.code === "ENOENT");
}

/**
 * Default docker seam: read-only docker CLI queries. The spike never runs
 * `docker exec` — observe-only by construction.
 */
export function defaultDockerRunner(args) {
  return spawnSync("docker", args, { encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
}

export function defaultPsRunner() {
  return spawnSync("ps", ["-axo", "pid=,etime=,command="], {
    encoding: "utf8",
    timeout: SPAWN_TIMEOUT_MS,
  });
}

function launcherProcesses(psRunner) {
  const res = psRunner();
  if (spawnFailed(res) || res.status !== 0) return { available: false, pids: [] };
  const pids = [];
  for (const line of res.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && LAUNCHER_RE.test(m[2])) pids.push(Number(m[1]));
  }
  return { available: true, pids };
}

function inspectContainer(dockerRunner, id) {
  const res = dockerRunner(["inspect", "-f", "{{.State.Running}}\t{{.State.Status}}", id]);
  if (spawnFailed(res)) return { available: false, state: null, running: null };
  if (res.status !== 0) return { available: true, state: "removed", running: false };
  const [running, status] = res.stdout.trim().split("\t");
  return {
    available: true,
    state: status || (running === "true" ? "running" : "exited"),
    running: running === "true",
  };
}

function sandcastleContainers(dockerRunner) {
  const res = dockerRunner(["ps", "--format", "{{.Names}}"]);
  if (spawnFailed(res)) return { available: false, names: [] };
  return {
    available: true,
    names: res.stdout
      .split("\n")
      .map((s) => s.trim())
      .filter((n) => n.startsWith("sandcastle-")),
  };
}

/**
 * The normalized instance shape (spike Q3). `live` is null when the fact is
 * undecidable without docker; liveness names the observable that decided it.
 * Status reuses #472's vocabulary where an artifact proves it; null otherwise.
 */
export function createProbes({
  root = process.cwd(),
  dockerRunner = defaultDockerRunner,
  psRunner = defaultPsRunner,
  now = () => new Date(),
  staleMs = AFK_STALE_MS_DEFAULT,
} = {}) {
  const base = resolve(root);
  const sc = join(base, ".sandcastle");

  function discoverAfk() {
    const out = [];
    const lockDir = join(sc, "afk.lock");
    const st = statMaybe(lockDir);
    if (st && st.isDirectory()) {
      const holder = readJsonMaybe(join(lockDir, "holder.json"));
      const ageMs = Math.max(0, now().getTime() - st.mtimeMs);
      const live = ageMs < staleMs;
      const perRun = newestEntry(join(sc, "logs"), (n) => /^main-sandcastle-.*\.log$/.test(n));
      out.push({
        kind: "afk",
        id: holder && holder.started ? `afk-${holder.started}` : "afk-unknown",
        live,
        liveness: live ? "live" : "stale-lock",
        startedAt: (holder && holder.started) || null,
        container: { id: null, name: null, state: null },
        worktree: null,
        branch: "afk/staging",
        session: perRun ? join(".sandcastle", "logs", perRun) : null,
        ticket: null,
        status: live ? "running" : "failed",
        source: ".sandcastle/afk.lock (dir mtime heartbeat + holder.json)",
        holderAgeMs: Math.round(ageMs),
        holderHostname: (holder && holder.hostname) || null,
        holderPid: (holder && holder.pid) || null,
        holderHead: (holder && holder.head) || null,
      });
    }
    const note = readJsonMaybe(`${lockDir}.stale-note.json`);
    if (note && note.previousHolder) {
      out.push({
        kind: "afk",
        id: note.previousHolder.started ? `afk-${note.previousHolder.started}` : "afk-unknown",
        live: false,
        liveness: "ended-takeover",
        startedAt: note.previousHolder.started || null,
        container: { id: null, name: null, state: null },
        worktree: null,
        branch: "afk/staging",
        session: null,
        ticket: null,
        status: "failed",
        source: ".sandcastle/afk.lock.stale-note.json",
        takenOverAt: note.takenOverAt || null,
      });
    }
    return out;
  }

  function discoverTui() {
    const sid = (readTextMaybe(join(sc, "sandbox-id")) || "").trim();
    const sidValid = SANDBOX_ID_RE.test(sid);
    const launchers = launcherProcesses(psRunner);
    const inspect = sidValid
      ? inspectContainer(dockerRunner, sid)
      : { available: false, state: null, running: null };
    if (!sidValid && launchers.pids.length === 0) {
      return { instances: [], inspect, launchers, sidValid };
    }
    let live;
    let liveness;
    let status;
    if (sidValid && inspect.available) {
      if (inspect.running) {
        live = true;
        liveness = launchers.pids.length > 0 ? "live" : "orphaned-container";
        status = "running";
      } else {
        live = false;
        liveness = inspect.state === "removed" ? "container-removed" : "container-exited";
        status = "done";
      }
    } else if (sidValid && !inspect.available) {
      live = null;
      liveness = "unknown-docker";
      status = null;
    } else {
      live = true;
      liveness = "host-process-alive";
      status = "running";
    }
    const sessions = join(sc, "pi-sessions");
    const session = newestEntry(sessions, (n, st) => n.endsWith(".jsonl") && st.isFile());
    const worktrees = join(sc, "worktrees");
    const worktree = newestEntry(worktrees, (n, st) => st.isDirectory());
    const worktreeMtime = worktree ? statMaybe(join(worktrees, worktree))?.mtime.toISOString() : null;
    return {
      inspect,
      launchers,
      sidValid,
      instances: [
        {
          kind: "tui",
          id: sidValid ? `tui-${sid}` : "tui-unidentified",
          live,
          liveness,
          startedAt: null,
          startedAtEstimate: worktreeMtime,
          container: { id: sidValid ? sid : null, name: null, state: inspect.state },
          worktree: worktree ? join(".sandcastle", "worktrees", worktree) : null,
          worktreeAttribution: "recency (not proven)",
          branch: null,
          session: session ? join(".sandcastle", "pi-sessions", session) : null,
          ticket: null,
          status,
          source: ".sandcastle/sandbox-id + docker inspect + ps (launcher process)",
          concurrency:
            launchers.pids.length > 1
              ? {
                  launcherProcesses: launchers.pids.length,
                  ambiguous: true,
                  note: "sandbox-id is singular; concurrent TUI runs overwrite it",
                }
              : null,
        },
      ],
    };
  }

  function discoverVito() {
    const runsDir = join(base, "vito", "orchestrator", ".runs");
    if (!existsSync(runsDir)) return [];
    const out = [];
    for (const entry of readdirSync(runsDir)) {
      const record = readJsonMaybe(join(runsDir, entry, "record.json"));
      if (!record) continue;
      out.push({
        kind: "vito-spawn",
        id: record.id || entry,
        live: record.status === "running",
        liveness: record.status === "running" ? "record-running" : "record-terminal",
        startedAt: record.startedAt || record.createdAt || null,
        container: record.container || null,
        worktree: record.worktree || null,
        branch: record.branch || null,
        session: record.session || null,
        ticket: null,
        taskBytes: record.task === undefined || record.task === null ? 0 : Buffer.byteLength(String(record.task)),
        status: record.status || null,
        source: "vito/orchestrator/.runs/<id>/record.json",
      });
    }
    return out;
  }

  function discover() {
    const tui = discoverTui();
    const containers = sandcastleContainers(dockerRunner);
    const instances = [...discoverAfk(), ...tui.instances, ...discoverVito()];
    return {
      instances,
      context: {
        root: base,
        dockerAvailable: containers.available,
        unattributedSandcastleContainers: containers.names,
        launcherProcesses: tui.launchers,
        dockerSeesTuiContainer: tui.inspect,
        notes: buildNotes(instances, tui, containers),
      },
    };
  }

  function afkLivenessPoll() {
    const lockDir = join(sc, "afk.lock");
    return () => {
      const st = statMaybe(lockDir);
      if (!st || !st.isDirectory()) return "ended";
      if (now().getTime() - st.mtimeMs >= staleMs) return "ended";
      return null;
    };
  }

  function tuiLivenessPoll(containerId) {
    let last = 0;
    let lastVerdict = null;
    return () => {
      const t = now().getTime();
      if (t - last < LIVENESS_POLL_MS_MIN) return lastVerdict;
      last = t;
      const inspect = inspectContainer(dockerRunner, containerId);
      if (!inspect.available) return null;
      lastVerdict = inspect.running ? null : "ended";
      return lastVerdict;
    };
  }

  function resolveStream(id) {
    if (!id) return null;
    if (id.startsWith("afk")) {
      const perRun = newestEntry(join(sc, "logs"), (n) => /^main-sandcastle-.*\.log$/.test(n));
      if (perRun) return join(sc, "logs", perRun);
      return join(sc, "logs", "afk.log");
    }
    if (id.startsWith("tui")) {
      const session = newestEntry(join(sc, "pi-sessions"), (n, st) => n.endsWith(".jsonl") && st.isFile());
      if (session) return join(sc, "pi-sessions", session);
    }
    return null;
  }

  return { discover, resolveStream, afkLivenessPoll, tuiLivenessPoll, root: base, sandcastleDir: sc };
}

function buildNotes(instances, tui, containers) {
  const notes = [];
  if (!containers.available)
    notes.push("docker CLI unavailable — container state undecidable here (host-only evidence)");
  else if (containers.names.length > 0)
    notes.push(
      `${containers.names.length} running sandcastle-* container(s), attribution unknown — no labels: discovery cannot name their owner (Q1 blocker)`,
    );
  if (tui.launchers.pids.length > 1)
    notes.push(
      `${tui.launchers.pids.length} tui.mts launcher processes — sandbox-id is singular, discovery undercounts concurrent TUI runs (Q1 blocker)`,
    );
  const afk = instances.filter((i) => i.kind === "afk");
  if (afk.length > 0 && afk.every((i) => !i.live))
    notes.push("no live AFK lock — the invocation ended or its lock went stale");
  return notes;
}

/**
 * Classify one stream line structurally. Never returns line content — the
 * observation contract exposes kind, byte length and the AFK issue number
 * only (spike Q4 redaction rule).
 */
export function classifyLine(line) {
  const trimmed = line.replace(/\r$/, "");
  if (!trimmed.trim()) return null;
  let kind = "line";
  let issue = null;
  let type = null;
  MARKER_RE.lastIndex = 0;
  const marker = MARKER_RE.exec(trimmed);
  if (marker) {
    kind = MARKER_KINDS[marker[1]];
    issue = Number(marker[2]);
  } else {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
        type = parsed.type;
        kind = `type:${parsed.type}`;
      }
    } catch {
      kind = "line";
    }
  }
  return { kind, issue, type, bytes: Buffer.byteLength(trimmed, "utf8") + 1 };
}

function emitCompleteLines(torn, offset, emitLine) {
  const parts = torn.split("\n");
  const remainder = parts.pop() ?? "";
  const lastEnd = offset - Buffer.byteLength(remainder, "utf8");
  const ends = new Array(parts.length);
  let end = lastEnd;
  for (let i = parts.length - 1; i >= 0; i--) {
    ends[i] = end;
    end -= Buffer.byteLength(parts[i], "utf8") + 1;
  }
  for (let i = 0; i < parts.length; i++) emitLine(parts[i], ends[i]);
  return remainder;
}

/**
 * The file-tail engine (spike Q2/Q5): poll-based, dependency-free. Reads only
 * complete lines (a torn final line waits for its newline), detects
 * truncation and rotation via size and inode, never re-emits a line, and
 * resumes exactly at a caller-supplied byte offset.
 */
export async function watchStream({
  file,
  from = "eof",
  intervalMs = POLL_INTERVAL_MS_DEFAULT,
  forMs = 30_000,
  poll = null,
  sink = () => {},
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = Date.now,
} = {}) {
  const started = now();
  let offset = from === "start" ? 0 : from === "eof" ? (statMaybe(file)?.size ?? 0) : Number(from);
  let fd = null;
  let seq = 0;
  let events = 0;
  let bytes = 0;
  let wakeups = 0;
  let torn = "";
  let attachLatencyMs = null;
  const deadline = forMs === null || forMs === undefined ? null : started + forMs;

  const emitGap = (reason, lostBytes) => {
    sink({ seq: null, at: new Date().toISOString(), kind: "gap", gap: reason, lostBytes, offset });
  };

  const emitLine = (line, endOffset) => {
    const classified = classifyLine(line);
    if (!classified) return;
    seq += 1;
    events += 1;
    bytes += classified.bytes;
    if (attachLatencyMs === null) attachLatencyMs = now() - started;
    sink({
      seq,
      at: new Date().toISOString(),
      kind: classified.kind,
      issue: classified.issue,
      type: classified.type,
      bytes: classified.bytes,
      offset: endOffset,
    });
  };

  const reopen = () => {
    closeSync(fd);
    fd = null;
    try {
      fd = openSync(file, "r");
    } catch {
      fd = null;
    }
  };

  try {
    for (;;) {
      wakeups += 1;
      const st = statMaybe(file);
      if (st) {
        if (fd === null) {
          try {
            fd = openSync(file, "r");
          } catch {
            fd = null;
          }
          if (fd !== null && offset > st.size) {
            emitGap("shrunk-before-open", offset - st.size);
            offset = 0;
          }
        } else if (fstatSync(fd).ino !== st.ino) {
          emitGap("rotated", offset);
          reopen();
          offset = 0;
          torn = "";
        } else if (st.size < offset) {
          emitGap("truncated", offset - st.size);
          reopen();
          offset = 0;
          torn = "";
        }
        while (fd !== null && offset < st.size) {
          const want = Math.min(TAIL_CHUNK_BYTES, st.size - offset);
          const buf = Buffer.alloc(want);
          const n = readSync(fd, buf, 0, want, offset);
          if (n <= 0) break;
          offset += n;
          torn += buf.subarray(0, n).toString("utf8");
          torn = emitCompleteLines(torn, offset, emitLine);
        }
      } else if (fd !== null) {
        emitGap("file-gone", offset);
        closeSync(fd);
        fd = null;
        offset = 0;
        torn = "";
      }
      if (poll && poll() === "ended") {
        sink({ seq: null, at: new Date().toISOString(), kind: "ended", offset });
        break;
      }
      if (deadline !== null && now() >= deadline) break;
      await sleep(intervalMs);
    }
  } finally {
    if (fd !== null) closeSync(fd);
  }
  return {
    file,
    offset,
    seq,
    events,
    bytes,
    wakeups,
    wallMs: now() - started,
    attachLatencyMs,
  };
}

function printEvent(ev, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(ev)}\n`);
    return;
  }
  if (ev.kind === "gap") {
    process.stdout.write(`evt kind=gap reason=${ev.gap} lostBytes=${ev.lostBytes} offset=${ev.offset}\n`);
    return;
  }
  if (ev.kind === "ended") {
    process.stdout.write(`evt kind=ended offset=${ev.offset}\n`);
    return;
  }
  const issuePart = ev.issue === null || ev.issue === undefined ? "" : ` issue=${ev.issue}`;
  process.stdout.write(`evt seq=${ev.seq} kind=${ev.kind}${issuePart} bytes=${ev.bytes} offset=${ev.offset}\n`);
}

function printState(state, asJson) {
  const line = `state file=${state.file} offset=${state.offset} seq=${state.seq} events=${state.events} bytes=${state.bytes} wakeups=${state.wakeups} wallMs=${state.wallMs} cpuMs=${state.cpuMs ?? ""} attachLatencyMs=${state.attachLatencyMs ?? "n/a"}`;
  process.stdout.write(`${asJson ? JSON.stringify(state) : line}\n`);
}

function printInstance(inst, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(inst)}\n`);
    return;
  }
  const parts = [
    inst.kind,
    inst.id,
    `live=${inst.live === null ? "?" : inst.live}`,
    `liveness=${inst.liveness}`,
    `status=${inst.status ?? "-"}`,
  ];
  if (inst.container && inst.container.id) parts.push(`container=${inst.container.id}`);
  if (inst.container && inst.container.state) parts.push(`containerState=${inst.container.state}`);
  if (inst.branch) parts.push(`branch=${inst.branch}`);
  if (inst.session) parts.push(`session=${inst.session}`);
  if (inst.worktree) parts.push(`worktree=${inst.worktree}`);
  if (inst.startedAt) parts.push(`started=${inst.startedAt}`);
  if (inst.holderAgeMs !== undefined) parts.push(`heartbeatAgeMs=${inst.holderAgeMs}`);
  if (inst.concurrency) parts.push(`concurrency=${inst.concurrency.launcherProcesses} launcher processes (ambiguous)`);
  parts.push(`source=${inst.source}`);
  process.stdout.write(`${parts.join(" ")}\n`);
}

function parseArgs(argv) {
  const out = { command: null, id: null, flags: {} };
  const valueFlags = ["root", "stale-ms", "file", "from", "interval", "for", "seconds", "filter"];
  const boolFlags = ["json", "quiet"];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const eq = name.indexOf("=");
      const key = eq === -1 ? name : name.slice(0, eq);
      if (boolFlags.includes(key)) {
        out.flags[key] = eq === -1 ? true : name.slice(eq + 1);
      } else if (valueFlags.includes(key)) {
        out.flags[key] = eq === -1 ? argv[++i] : name.slice(eq + 1);
      } else {
        throw new Error(`unknown flag --${key}`);
      }
    } else if (out.command === null) {
      out.command = arg;
    } else if (out.id === null) {
      out.id = arg;
    } else {
      throw new Error(`unexpected argument '${arg}'`);
    }
  }
  return out;
}

const USAGE = `usage: node observe-probe.mjs <command> [args] [flags]

commands:
  list [--root <dir>] [--json] [--stale-ms <ms>]
      Discover live TUI / AFK / vito-spawn instances from existing artifacts.
  watch <id> [--file <path>] [--for <dur>] [--from start|eof|<offset>]
        [--interval <ms>] [--root <dir>] [--json]
      Tail the instance's event source of record; exits when --for elapses or
      the instance ends. Prints a state line (offset for clean resume).
  measure --file <path> [--seconds <dur>] [--interval <ms>] [--quiet] [--root <dir>]
      Transport cost of the file tail over a window: cpu, wakeups, bytes,
      attach latency.
  labels [--filter <k=v>] [--root <dir>]
      The docker-label discovery candidate: queryable only when the creator
      stamped labels (read-only docker queries, never docker exec).

redaction: events carry kind, byte length and AFK issue numbers only — never
line content, never prompts, never session text.
`;

async function runWatch(probes, parsed) {
  const file = parsed.flags.file ? resolve(parsed.flags.file) : probes.resolveStream(parsed.id);
  if (!file) {
    process.stderr.write(`no stream file resolved for id '${parsed.id}' — pass --file <path>\n`);
    return 1;
  }
  const fromFlag = parsed.flags.from ?? "eof";
  const from = fromFlag === "start" || fromFlag === "eof" ? fromFlag : Number(fromFlag);
  if (Number.isNaN(from)) throw new Error("--from must be start|eof|<offset>");
  const forMs = parseDuration(parsed.flags.for ?? "30s");
  const intervalMs = parseDuration(parsed.flags.interval ?? `${POLL_INTERVAL_MS_DEFAULT}ms`);
  const asJson = parsed.flags.json !== undefined;
  let poll = null;
  if (parsed.id) {
    const { instances } = probes.discover();
    const inst = instances.find((i) => i.id === parsed.id);
    if (inst && inst.kind === "afk") poll = probes.afkLivenessPoll();
    else if (inst && inst.kind === "tui" && inst.container && inst.container.id)
      poll = probes.tuiLivenessPoll(inst.container.id);
  }
  const cpuStart = process.cpuUsage();
  const state = await watchStream({ file, from, intervalMs, forMs, poll, sink: (ev) => printEvent(ev, asJson) });
  const cpu = process.cpuUsage(cpuStart);
  state.cpuMs = Math.round((cpu.user + cpu.system) / 1000);
  printState(state, asJson);
  return 0;
}

async function runMeasure(probes, parsed) {
  if (!parsed.flags.file) throw new Error("measure needs --file <path>");
  const file = resolve(parsed.flags.file);
  const seconds = parseDuration(parsed.flags.seconds ?? "60s");
  const intervalMs = parseDuration(parsed.flags.interval ?? `${POLL_INTERVAL_MS_DEFAULT}ms`);
  const quiet = parsed.flags.quiet !== undefined;
  const cpuStart = process.cpuUsage();
  const state = await watchStream({
    file,
    from: "start",
    intervalMs,
    forMs: seconds,
    sink: quiet ? () => {} : (ev) => printEvent(ev, false),
  });
  const cpu = process.cpuUsage(cpuStart);
  state.cpuMs = Math.round((cpu.user + cpu.system) / 1000);
  printState(state, false);
  return 0;
}

function runList(probes, parsed) {
  const { instances, context } = probes.discover();
  const asJson = parsed.flags.json !== undefined;
  for (const inst of instances) printInstance(inst, asJson);
  if (asJson) process.stdout.write(`${JSON.stringify({ context })}\n`);
  else for (const note of context.notes) process.stdout.write(`discovery: ${note}\n`);
  return 0;
}

function runLabels(parsed) {
  const args = ["ps", "-a", "--format", "{{.ID}} {{.Names}} {{.Labels}}"];
  if (parsed.flags.filter) args.push("--filter", `label=${parsed.flags.filter}`);
  const res = defaultDockerRunner(args);
  if (spawnFailed(res)) {
    process.stdout.write("docker CLI unavailable — the label candidate is host-only evidence\n");
    return 0;
  }
  process.stdout.write(res.stdout || "(no containers matched)\n");
  return 0;
}

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (e) {
    process.stderr.write(`${e.message}\n${USAGE}`);
    return 2;
  }
  const probes = createProbes({
    root: parsed.flags.root ? resolve(parsed.flags.root) : process.cwd(),
    staleMs: parsed.flags["stale-ms"] ? Number(parsed.flags["stale-ms"]) : AFK_STALE_MS_DEFAULT,
  });
  try {
    switch (parsed.command) {
      case "list":
        return runList(probes, parsed);
      case "watch":
        return await runWatch(probes, parsed);
      case "measure":
        return await runMeasure(probes, parsed);
      case "labels":
        return runLabels(parsed);
      default:
        process.stderr.write(USAGE);
        return 2;
    }
  } catch (e) {
    process.stderr.write(`observe-probe: ${e.message}\n`);
    return 1;
  }
}

const invokedDirectly = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  process.on("SIGINT", () => process.exit(130));
  process.on("SIGTERM", () => process.exit(143));
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
