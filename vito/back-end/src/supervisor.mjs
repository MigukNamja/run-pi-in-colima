import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { makeRunId, runRecordPath } from "../../orchestrator/src/run-record.mjs";
import { StewardHttpError, missingModelsMessage, preflightOrchestrator, tailChars } from "./supervisor-errors.mjs";
import { newLive, reapChild, signalGroup, wireChild } from "./supervisor-child.mjs";

export { StewardHttpError, STDERR_CAPTURE_CHARS, missingModelsMessage, preflightOrchestrator, tailChars } from "./supervisor-errors.mjs";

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
    const live = newLive(id, proc.pid);
    this.#live = live;
    wireChild(proc, live, { out: this.#out, err: this.#err, onExit: (code, signal, error) => this.#reap(live, code, signal, error) });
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
    signalGroup(live, "SIGTERM");
    live.killTimer = setTimeout(() => signalGroup(live, "SIGKILL"), this.#termGraceMs);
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
      signalGroup(live, "SIGTERM");
      live.killTimer = setTimeout(() => signalGroup(live, "SIGKILL"), this.#shutdownGraceMs);
      live.killTimer.unref?.();
    }
    await Promise.race([live.exited, sleep(this.#shutdownGraceMs + 250)]);
  }

  #reap(live, code, signal, error) {
    reapChild(live, {
      runsDir: this.#runsDir,
      failures: this.#failures,
      err: this.#err,
      onChildExit: this.#onChildExit,
      clearLive: () => {
        if (this.#live === live) this.#live = null;
      },
    }, code, signal, error);
  }
}
