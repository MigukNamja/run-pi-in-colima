import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { makeRunId, readRunRecord, runRecordPath, transitionRunRecord, writeRunRecord } from "../../orchestrator/src/run-record.mjs";
import {
  MAX_CONCURRENT_RUNS,
  SLOT_RELEASING_STATUSES,
  copyPendingAttachments,
  enqueueRun,
  queueOrder,
  readRecordsTolerant,
  reconcileRuns,
  requestArgv,
} from "../../orchestrator/src/run-queue.mjs";
import { StewardHttpError, missingModelsMessage, preflightOrchestrator, tailChars } from "./supervisor-errors.mjs";
import { assertDiskFloor, readVolume } from "./supervisor-disk.mjs";
import { DEFAULT_BUDGET_MS, accrueBudget } from "./supervisor-budget.mjs";
import { DEFAULT_QUIET_MS, watchQuiet } from "./quietwatch.mjs";
import { superviseStep } from "./supervisor-step.mjs";
import { newLive, reapChild, signalGroup, statusOf, wireChild } from "./supervisor-child.mjs";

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
  #lives = new Map();
  #pumpTimer = null;
  #maxConcurrent;
  #failures = new Map();
  #readVolume;
  #budgetMs;
  #postCard;
  #pumpMs;
  #quietMs;
  #settleCard;
  #now;
  #stepLauncher;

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
    maxConcurrent = MAX_CONCURRENT_RUNS,
    readVolumeImpl = readVolume,
    budgetMs = DEFAULT_BUDGET_MS,
    pumpMs = 1000,
    postCard = null,
    quietMs = DEFAULT_QUIET_MS,
    settleCard = null,
    now = Date.now,
    stepLauncher = null,
  }) {
    this.#stepLauncher = stepLauncher;
    this.#quietMs = quietMs;
    this.#settleCard = settleCard;
    this.#now = now;
    this.#budgetMs = budgetMs;
    this.#postCard = postCard;
    this.#pumpMs = pumpMs;
    this.#readVolume = readVolumeImpl;
    this.#maxConcurrent = maxConcurrent;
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
    return this.#lives.keys().next().value ?? null;
  }

  get activeRunIds() {
    return [...this.#lives.keys()];
  }

  get queuedRunIds() {
    return queueOrder(readRecordsTolerant(this.#runsDir)).map((record) => record.id).filter((id) => !this.#lives.has(id));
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
    assertDiskFloor(this.#runsDir, this.#readVolume);
    this.#preflight({ repoRoot: this.#repoRoot, command: this.#command, spawnSyncImpl: this.#spawnSyncImpl });
    const id = makeRunId();
    const slotFree = this.#freeSlots() > 0 && this.queuedRunIds.length === 0;
    const attachments = slotFree ? (options.attachments ?? []) : copyPendingAttachments(this.#runsDir, id, options.attachments ?? []);
    enqueueRun(this.#runsDir, { runId: id, task, model: options.model ?? null, base: options.base ?? null, attachments, issue: options.issue ?? null, resumeOf: options.resumeOf ?? null });
    this.#armPump();
    this.#pump();
    return id;
  }

  reconcile() {
    const interrupted = reconcileRuns(this.#runsDir, { isOwned: (id) => this.#lives.has(id) });
    for (const id of interrupted) this.#stepLauncher?.cleanup?.(id);
    this.#armPump();
    try {
      this.#preflight({ repoRoot: this.#repoRoot, command: this.#command, spawnSyncImpl: this.#spawnSyncImpl });
      this.#pump();
    } catch (e) {
      this.#err.write(`steward: queued runs wait — ${e?.message ?? e}\n`);
    }
    return interrupted;
  }

  #freeSlots() {
    let held = 0;
    for (const id of this.#lives.keys()) {
      const status = statusOf(this.#runsDir, id);
      if (!SLOT_RELEASING_STATUSES.includes(status)) held += 1;
    }
    return this.#maxConcurrent - held;
  }

  #armPump() {
    if (this.#pumpTimer) return;
    this.#pumpTimer = setInterval(() => this.#pump(), this.#pumpMs);
    this.#pumpTimer.unref?.();
  }

  #enforceBudgets() {
    const now = this.#now();
    for (const live of this.#lives.values()) {
      watchQuiet(live, { now, quietMs: this.#quietMs, postCard: this.#postCard, settleCard: this.#settleCard });
      accrueBudget(live, { runsDir: this.#runsDir, now, budgetMs: this.#budgetMs, stop: (l) => this.cancel(l.id), postCard: this.#postCard });
    }
  }

  #pump() {
    this.#enforceBudgets();
    let free = this.#freeSlots();
    for (const id of this.queuedRunIds) {
      if (free <= 0) break;
      try {
        this.#spawnQueued(readRunRecord(this.#runsDir, id));
        free -= 1;
      } catch (e) {
        this.#err.write(`steward: could not start queued run ${id} — ${e?.message ?? e}\n`);
      }
    }
  }

  #spawnStep(record) {
    const live = newLive(record.id, null);
    live.isStep = true;
    this.#lives.set(record.id, live);
    superviseStep({ launch: this.#stepLauncher, runsDir: this.#runsDir, live, out: this.#out, err: this.#err, onExit: (code, signal, error) => this.#reap(live, code, signal, error) });
  }

  #spawnQueued(record) {
    if (this.#stepLauncher) return this.#spawnStep(record);
    const id = record.id;
    const argv = [...this.#baseArgs, record.task, "--run-id", id, ...requestArgv(record)];
    const proc = this.#spawnImpl(this.#command, argv, {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...this.#env, VITO_RUNS_DIR: this.#runsDir, VITO_REPO_ROOT: this.#repoRoot },
    });
    const live = newLive(id, proc.pid);
    this.#lives.set(id, live);
    wireChild(proc, live, { out: this.#out, err: this.#err, onExit: (code, signal, error) => this.#reap(live, code, signal, error) });
    this.#out.write(`steward: spawned run ${id} (pid ${proc.pid})\n`);
  }

  cancel(id) {
    const live = this.#lives.get(id);
    if (!live) {
      const queued = this.queuedRunIds.includes(id);
      if (queued) {
        const record = readRunRecord(this.#runsDir, id);
        writeRunRecord(this.#runsDir, transitionRunRecord(record, "cancelled", { exitReason: "cancelled" }));
        return { id, signal: null };
      }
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
    if (this.#pumpTimer) clearInterval(this.#pumpTimer);
    this.#pumpTimer = null;
    const lives = [...this.#lives.values()];
    for (const live of lives) {
      if (live.cancelRequested) continue;
      live.cancelRequested = true;
      signalGroup(live, "SIGTERM");
      live.killTimer = setTimeout(() => signalGroup(live, "SIGKILL"), this.#shutdownGraceMs);
      live.killTimer.unref?.();
    }
    if (lives.length > 0) await Promise.race([Promise.all(lives.map((live) => live.exited)), sleep(this.#shutdownGraceMs + 250)]);
    await this.#stepLauncher?.dispose?.();
  }

  #reap(live, code, signal, error) {
    reapChild(live, {
      runsDir: this.#runsDir,
      failures: this.#failures,
      err: this.#err,
      onChildExit: this.#onChildExit,
      clearLive: () => {
        if (this.#lives.get(live.id) === live) this.#lives.delete(live.id);
      },
    }, code, signal, error);
    if (this.#pumpTimer) this.#pump();
  }
}
