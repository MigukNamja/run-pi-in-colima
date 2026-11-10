import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { makeRunId, runRecordPath } from "../../orchestrator/src/run-record.mjs";

export class StewardHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const STDERR_CAPTURE_CHARS = 4000;

export function tailChars(text, cap) {
  return text.length <= cap ? text : text.slice(text.length - cap);
}

export function missingModelsMessage(modelsJson) {
  return `ERROR: ${modelsJson} missing — run bin/init-repo.sh to provision (it copies your host provider config into the repo).`;
}

export function preflightOrchestrator({ repoRoot, command = "node", spawnSyncImpl = spawnSync } = {}) {
  const probe = spawnSyncImpl(command, ["--version"], { encoding: "utf8" });
  if (probe.error) {
    throw new StewardHttpError(503, `the orchestrator cannot start: '${command}' is not available (${probe.error.code ?? probe.error.message})`);
  }
  const modelsJson = join(repoRoot, ".sandcastle", "models.json");
  if (!existsSync(modelsJson)) {
    throw new StewardHttpError(503, missingModelsMessage(modelsJson));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class Supervisor {
  #runsDir;
  #repoRoot;
  #command;
  #baseArgs;
  #spawnImpl;
  #spawnSyncImpl;
  #preflight;
  #termGraceMs;
  #shutdownGraceMs;
  #env;
  #out;
  #err;
  #onChildExit;
  #live = null;
  #failures = new Map();

  constructor({
    runsDir,
    spawnOnePath,
    repoRoot,
    command = "node",
    spawnImpl = spawn,
    spawnSyncImpl = spawnSync,
    preflight = preflightOrchestrator,
    termGraceMs = 10000,
    shutdownGraceMs = 5000,
    env = process.env,
    out = process.stdout,
    err = process.stderr,
    onChildExit = null,
  }) {
    this.#runsDir = runsDir;
    this.#repoRoot = repoRoot;
    this.#command = command;
    this.#baseArgs = spawnOnePath ? [spawnOnePath] : [];
    this.#spawnImpl = spawnImpl;
    this.#spawnSyncImpl = spawnSyncImpl;
    this.#preflight = preflight;
    this.#termGraceMs = termGraceMs;
    this.#shutdownGraceMs = shutdownGraceMs;
    this.#env = env;
    this.#out = out;
    this.#err = err;
    this.#onChildExit = onChildExit;
  }

  get activeRunId() {
    return this.#live?.id ?? null;
  }

  startReadiness() {
    try {
      this.#preflight({ repoRoot: this.#repoRoot, command: this.#command, spawnSyncImpl: this.#spawnSyncImpl });
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: e?.message ?? String(e) };
    }
  }

  start(task, options = {}) {
    if (this.#live) {
      throw new StewardHttpError(409, `a run is already live (run ${this.#live.id}) — cancel it or wait for it to finish before starting another`);
    }
    this.#preflight({ repoRoot: this.#repoRoot, command: this.#command, spawnSyncImpl: this.#spawnSyncImpl });
    const id = makeRunId();
    const argv = [...this.#baseArgs, task, "--run-id", id];
    if (options.model) argv.push("--model", options.model);
    if (options.base) argv.push("--base", options.base);
    for (const attachment of options.attachments ?? []) argv.push("--attachment", attachment);
    const proc = this.#spawnImpl(this.#command, argv, {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: this.#env,
    });
    const live = { id, pid: proc.pid, cancelRequested: false, done: false, stderr: "", killTimer: null, resolveExit: null, exited: null };
    live.exited = new Promise((resolveExit) => {
      live.resolveExit = resolveExit;
    });
    this.#live = live;
    proc.stdout?.on("data", (chunk) => this.#out.write(chunk));
    proc.stderr?.on("data", (chunk) => {
      this.#err.write(chunk);
      if (live.stderr.length < STDERR_CAPTURE_CHARS) live.stderr += chunk.toString();
    });
    proc.on("error", (e) => this.#reap(live, null, null, e));
    proc.on("exit", (code, signal) => this.#reap(live, code, signal, null));
    this.#out.write(`steward: spawned run ${id} (pid ${proc.pid})\n`);
    return id;
  }

  cancel(id) {
    const live = this.#live;
    if (!live || live.id !== id) {
      if (existsSync(runRecordPath(this.#runsDir, id))) {
        throw new StewardHttpError(409, `run ${id} is not a child of this steward — it was started outside this steward or has already exited`);
      }
      throw new StewardHttpError(404, `unknown run '${id}'`);
    }
    if (live.cancelRequested) {
      throw new StewardHttpError(409, `cancellation of run ${id} was already signalled`);
    }
    live.cancelRequested = true;
    this.#signalGroup(live, "SIGTERM");
    live.killTimer = setTimeout(() => this.#signalGroup(live, "SIGKILL"), this.#termGraceMs);
    live.killTimer.unref?.();
    return { id, signal: "SIGTERM" };
  }

  failureFor(id) {
    return this.#failures.get(id) ?? null;
  }

  async dispose() {
    const live = this.#live;
    if (!live) return;
    if (!live.cancelRequested) {
      live.cancelRequested = true;
      this.#signalGroup(live, "SIGTERM");
      live.killTimer = setTimeout(() => this.#signalGroup(live, "SIGKILL"), this.#shutdownGraceMs);
      live.killTimer.unref?.();
    }
    await Promise.race([live.exited, sleep(this.#shutdownGraceMs + 250)]);
  }

  #signalGroup(live, signal) {
    if (live.done || live.pid === null || live.pid === undefined) return;
    try {
      process.kill(-live.pid, signal);
    } catch {
      try {
        process.kill(live.pid, signal);
      } catch {}
    }
  }

  #reap(live, code, signal, error) {
    if (live.done) return;
    live.done = true;
    if (live.killTimer) {
      clearTimeout(live.killTimer);
      live.killTimer = null;
    }
    if (this.#live === live) this.#live = null;
    const recordWritten = existsSync(runRecordPath(this.#runsDir, live.id));
    if (error || !recordWritten) {
      const reason = live.stderr.trim()
        || (error ? `orchestrator failed to start: ${error.message}` : `orchestrator exited with ${signal ?? code} before writing a record`);
      this.#failures.set(live.id, tailChars(reason, STDERR_CAPTURE_CHARS));
    }
    this.#err.write(`steward: run ${live.id} exited (${signal ?? code})\n`);
    this.#onChildExit?.(live.id);
    live.resolveExit?.();
  }
}
