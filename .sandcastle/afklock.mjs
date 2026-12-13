
import assert from "node:assert/strict";
import { execFile as execFileCb, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { hostname } from "node:os";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { armSignalPolicy, ensureStderrSink } from "./signalpolicy.mjs";
import { Worker } from "node:worker_threads";

const execFileP = promisify(execFileCb);

export const HEARTBEAT_MS_DEFAULT = 5_000;
export const STALE_MS_DEFAULT = 30_000;

const FUTURE_SKEW_CAP_MS = 6 * 60 * 60 * 1000;

const HOLDER_FILE = "holder.json";
const NOTE_SUFFIX = ".stale-note.json";
const TAKE_SALT_BYTES = 8;

const WORKER_SRC = `
const { utimesSync } = await import("node:fs");
const { workerData } = await import("node:worker_threads");
const touch = () => { try { const t = new Date(); utimesSync(workerData.dir, t, t); } catch {} };
touch();
setInterval(touch, workerData.intervalMs);
`;

function startHeartbeat(dir, intervalMs) {
  assert(typeof dir === "string" && dir.length > 0, `startHeartbeat touches ${JSON.stringify(dir)} on every beat, and a path that is not the lock directory leaves a held lock looking stale`);
  assert(Number.isInteger(intervalMs) && intervalMs > 0, `startHeartbeat beats every ${JSON.stringify(intervalMs)}ms, and an interval that is not a positive number stops the heart and takes a live run over`);
  const worker = new Worker(WORKER_SRC, { eval: true, workerData: { dir, intervalMs } });
  worker.unref();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    worker.terminate();
  };
}

export function currentHead(repoDir) {
  assert(typeof repoDir === "string" && repoDir.length > 0, `currentHead reads the HEAD of ${JSON.stringify(repoDir)}, and a path that is not the checkout answers the HEAD of whatever directory the process happens to be in`);
  let head = "";
  try {
    head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    head = "";
  }
  assert(head === "" || /^[0-9a-f]{40,64}$/i.test(head), `currentHead read ${JSON.stringify(head)} as the HEAD of ${repoDir}, and the holder record prints that value to the operator, so anything that is not a whole sha or the empty answer sends them to a commit that does not exist`);
  return head;
}

function takeDir(lockDir, tag) {
  assert(typeof lockDir === "string" && lockDir.length > 0, `takeDir moves ${JSON.stringify(lockDir)} aside under the tag it is given, and an empty path renames the working directory itself`);
  assert(typeof tag === "string" && tag.length > 0, `takeDir names the moved lock ${JSON.stringify(tag)}, and a tag that is not text moves the lock aside under a name no release can find`);
  const aside = `${lockDir}.${tag}-${process.pid}-${Date.now()}-${randomBytes(TAKE_SALT_BYTES).toString("hex")}`;
  try {
    renameSync(lockDir, aside);
    return aside;
  } catch {
    return null;
  }
}

export function readHolder(lockDir) {
  assert(typeof lockDir === "string", `readHolder reads the holder record out of ${JSON.stringify(lockDir)}, and a path that is not the lock directory answers no holder for a lock another run holds`);
  try {
    const holder = JSON.parse(readFileSync(join(lockDir, HOLDER_FILE), "utf8"));
    assert(holder === null || typeof holder === "object", `readHolder reads ${JSON.stringify(holder)} as the record the lock was taken under, and a holder that is not a record compares against nothing and passes for no run at all`);
    return holder;
  } catch {
    return null;
  }
}

function ageFromMtime(mtimeMs, now) {
  const skew = mtimeMs - now;
  const age = skew > FUTURE_SKEW_CAP_MS ? skew : Math.max(0, -skew);
  assert(Number.isFinite(mtimeMs) && Number.isFinite(now), `ageFromMtime measures an mtime of ${mtimeMs} against a clock reading ${now}, and an mtime or a clock that is not a number carries the NaN into the refusal an operator reads as how long they have waited`);
  assert(mtimeMs > now || age === now - mtimeMs, `ageFromMtime reports ${age}ms for a lock whose mtime is ${now - mtimeMs}ms behind the clock, and an age that is not the elapsed time lets a live lock read stale and be taken over`);
  return age;
}

export function lockAgeMs(lockDir, now = Date.now()) {
  assert(typeof lockDir === "string", `lockAgeMs measures how long ${JSON.stringify(lockDir)} has been held, and a path that is not the lock directory reads a held lock as fresh forever`);
  assert(Number.isFinite(now), `lockAgeMs measures the age against ${JSON.stringify(now)}, and a clock that is not a number makes every lock read stale and hands the lock to the next launch`);
  try {
    return ageFromMtime(statSync(lockDir).mtimeMs, now);
  } catch {
    return 0;
  }
}

export function formatDuration(ms) {
  assert(Number.isFinite(ms), `formatDuration renders ${JSON.stringify(ms)} as the age an operator has waited, and a duration that is not a number tells them they have waited for NaN`);
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const seconds = s % 60;
  const minutes = m % 60;
  const rendered = s < 60 ? `${s}s` : m < 60 ? (seconds ? `${m}m${seconds}s` : `${m}m`) : (minutes ? `${h}h${minutes}m` : `${h}h`);
  assert(/[0-9][smh]$/.test(rendered) && !rendered.includes("-"), `formatDuration rendered ${rendered} for ${ms}ms, and a duration with no unit or a minus sign is not an age an operator can wait on`);
  return rendered;
}

export function refusalMessage({ lockDir, holder, ageMs, staleMs }) {
  assert(typeof lockDir === "string" && lockDir.length > 0, `refusalMessage tells the operator which lock to wait on, ${JSON.stringify(lockDir)}, and a refusal that names no path leaves them waiting on nothing`);
  assert(Number.isFinite(staleMs) && Number.isFinite(ageMs), `refusalMessage reports the lock held for ${JSON.stringify(ageMs)} of ${JSON.stringify(staleMs)}ms, and a duration that is not a number tells an operator their run has been held for NaN seconds`);
  const tail = `Only one AFK run may sync at a time — wait for it to finish and re-run it. A dead lock goes stale (no heartbeat for ${Math.round(staleMs / 1000)}s) and the next launch takes over automatically.`;
  if (holder) {
    return `AFK run refused: another AFK run holds the single-flight lock ${lockDir} — started ${holder.started} on ${holder.hostname} at HEAD ${holder.head || "(unknown)"}, held for ${formatDuration(ageMs)}. ${tail}`;
  }
  return `AFK run refused: ${lockDir} exists but its holder is unreadable (held for ${formatDuration(ageMs)}). ${tail}`;
}

function lockSnapshot(lockDir, atMs) {
  assert(typeof lockDir === "string", `lockSnapshot looks at ${JSON.stringify(lockDir)} to decide whether a run holds the lock, and a path that is not the lock directory takes a held lock over`);
  assert(Number.isFinite(atMs), `lockSnapshot measures the held lock against ${JSON.stringify(atMs)}, and a clock that is not a number never reaches the staleness threshold`);
  try {
    const st = statSync(lockDir);
    return { lockDir, present: true, holder: readHolder(lockDir), ageMs: ageFromMtime(st.mtimeMs, atMs) };
  } catch {
    return { lockDir, present: false, holder: null, ageMs: 0 };
  }
}

function refusalFromSnapshot(snap, staleMs) {
  assert(typeof snap?.lockDir === "string", `refusalFromSnapshot refuses on the lock ${JSON.stringify(snap?.lockDir)}, and a snapshot with no path refuses the operator on a blank wait`);
  assert(Number.isFinite(snap?.ageMs), `refusalFromSnapshot reports the lock as held for ${JSON.stringify(snap?.ageMs)}, and a duration that is not a number tells the operator they have waited for NaN seconds`);
  return {
    acquired: false,
    holder: snap.holder,
    ageMs: snap.ageMs,
    message: refusalMessage({ lockDir: snap.lockDir, holder: snap.holder, ageMs: snap.ageMs, staleMs }),
  };
}

function createLockDir(lockDir) {
  assert(typeof lockDir === "string" && lockDir.length > 0, `createLockDir makes ${JSON.stringify(lockDir)} the single-flight lock, and an empty path takes a lock on the working directory that every concurrent run takes with it`);
  try {
    mkdirSync(lockDir);
  } catch (e) {
    if (e?.code === "EEXIST") return false;
    throw e;
  }
  const made = statSync(lockDir, { throwIfNoEntry: false });
  assert(made !== undefined && made.isDirectory(), `createLockDir reports ${lockDir} as this run's lock and it is not a directory any more, so the single-flight path was pulled out from under the mkdir and the run would go on holding nothing`);
  return true;
}

function holderIsOurs(taken, holder) {
  assert(typeof taken === "string", `holderIsOurs re-reads the holder record in ${JSON.stringify(taken)} before it removes the lock, and a path that is not the moved directory deletes a lock another run took`);
  assert(Number.isInteger(holder?.pid), `holderIsOurs compares the live holder's pid against ${JSON.stringify(holder?.pid)}, and a holder with no pid matches a foreign holder's missing pid and calls the other run's lock its own`);
  const cur = readHolder(taken);
  if (!cur) return false;
  return cur.pid === holder.pid && cur.started === holder.started;
}

function restoreTakenDir(taken, lockDir) {
  assert(typeof taken === "string" && taken.length > 0, `restoreTakenDir puts ${JSON.stringify(taken)} back where the lock was, and an empty path leaves the moved lock gone`);
  assert(typeof lockDir === "string" && lockDir.length > 0, `restoreTakenDir puts the lock back at ${JSON.stringify(lockDir)}, and a path that is not the lock directory leaves the run holding no lock at all`);
  try {
    renameSync(taken, lockDir);
  } catch {
  }
}

function releaseFreshTake(lockDir, holder) {
  assert(typeof lockDir === "string" && lockDir.length > 0, `releaseFreshTake gives up the lock at ${JSON.stringify(lockDir)}, and an empty path releases whatever directory the process happens to be in`);
  assert(typeof holder === "object" && holder !== null, `releaseFreshTake gives up the lock held under ${JSON.stringify(holder?.pid)}, and a holder that is not a record releases a lock another run still holds`);
  try {
    const taken = takeDir(lockDir, "release");
    if (!taken) return;
    if (holderIsOurs(taken, holder)) {
      rmSync(taken, { recursive: true, force: true });
      return;
    }
    restoreTakenDir(taken, lockDir);
  } catch {
  }
}

function acquireFreshTake(lockDir, { repoDir, heartbeatMs }, startedAt) {
  assert(typeof lockDir === "string" && lockDir.length > 0, `acquireFreshTake takes the single-flight lock at ${JSON.stringify(lockDir)}, and an empty path takes a lock every concurrent run takes at once`);
  assert(startedAt instanceof Date, `acquireFreshTake records the lock as taken at ${JSON.stringify(String(startedAt))}, and a start that is not a timestamp leaves the holder record with no time a human can read`);
  if (!createLockDir(lockDir)) return null;
  const holder = {
    hostname: hostname(),
    started: startedAt.toISOString(),
    head: repoDir ? currentHead(repoDir) : "",
    pid: process.pid,
  };
  writeFileSync(join(lockDir, HOLDER_FILE), JSON.stringify(holder) + "\n");
  const stopHeartbeat = startHeartbeat(lockDir, heartbeatMs);
  let released = false;
  const release = () => {
    assert(typeof lockDir === "string" && lockDir.length > 0, `release gives up the lock at ${JSON.stringify(lockDir)}, and an empty path releases whatever directory the process happens to be holding`);
    assert(typeof holder.started === "string" && holder.started.length > 0, `release gives up the lock this run took at ${JSON.stringify(holder.started)}, and the timestamp is half of what holderIsOurs compares — a start it does not carry would match another run's missing one and drop the other run's lock`);
    if (released) return;
    released = true;
    stopHeartbeat();
    releaseFreshTake(lockDir, holder);
  };
  return { acquired: true, holder, release };
}

function acquireStaleTake(lockDir, startedAt) {
  assert(typeof lockDir === "string" && lockDir.length > 0, `acquireStaleTake leaves the takeover note beside ${JSON.stringify(lockDir)}, and an empty path writes the note of a dead run nowhere`);
  assert(startedAt instanceof Date, `acquireStaleTake notes the takeover at ${JSON.stringify(String(startedAt))}, and a start that is not a timestamp leaves the human with a note that says when nothing happened`);
  const aside = takeDir(lockDir, "stale");
  if (!aside) return false;
  const previous = readHolder(aside);
  try {
    rmSync(aside, { recursive: true, force: true });
  } catch {
  }
  try {
    writeFileSync(
      lockDir + NOTE_SUFFIX,
      JSON.stringify({ takenOverAt: new Date(startedAt.getTime()).toISOString(), previousHolder: previous }, null, 2) + "\n",
    );
  } catch {
  }
  return true;
}

function acquireAttempt(lockDir, opts, startedAt) {
  assert(typeof lockDir === "string" && lockDir.length > 0, `acquireAttempt takes or refuses the lock at ${JSON.stringify(lockDir)}, and an empty path lets every launch of the night take the same lock`);
  assert(Number.isFinite(opts?.staleMs), `acquireAttempt takes a dead lock over after ${JSON.stringify(opts?.staleMs)}ms, and a window that is not a number never takes one over`);
  const snap = lockSnapshot(lockDir, startedAt.getTime());
  if (!snap.present) return acquireFreshTake(lockDir, opts, startedAt);
  if (snap.ageMs < opts.staleMs) return refusalFromSnapshot(snap, opts.staleMs);
  if (!acquireStaleTake(lockDir, startedAt)) return null;
  return acquireFreshTake(lockDir, opts, startedAt);
}

export function acquireLock({ lockDir, repoDir, heartbeatMs = HEARTBEAT_MS_DEFAULT, staleMs = STALE_MS_DEFAULT, now = new Date() } = {}) {
  assert(typeof lockDir === "string" && lockDir.length > 0, `acquireLock takes the single-flight lock every AFK run shares at ${JSON.stringify(lockDir)}, and an empty path takes a lock the next run takes with it`);
  assert(Number.isFinite(staleMs) && staleMs > 0, `acquireLock takes a dead lock over after ${JSON.stringify(staleMs)}ms with no heartbeat, and a window that is not a positive number pins a dead lock forever`);
  ensureStderrSink();
  const startedAt = now instanceof Date ? now : new Date(now);
  const opts = { repoDir, heartbeatMs, staleMs };
  const first = acquireAttempt(lockDir, opts, startedAt);
  if (first) return first;
  const second = acquireAttempt(lockDir, opts, startedAt);
  if (second) return second;
  return refusalFromSnapshot(lockSnapshot(lockDir, startedAt.getTime()), staleMs);
}

export const TRAP_SIGNAL_POLICY = Object.freeze({
  signals: Object.freeze(["SIGINT", "SIGTERM", "SIGHUP"]),
  once: true,
  disarm: false,
  deferred: false,
  reraise: "none",
  exitCodes: Object.freeze({ SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }),
});

export function installTrapCleanup(release) {
  assert(typeof release === "function", `installTrapCleanup runs ${typeof release} when a trap fires, and a step that is not callable throws inside the signal handler instead of giving the single-flight lock back`);
  assert(TRAP_SIGNAL_POLICY.signals.every((sig) => Number.isInteger(TRAP_SIGNAL_POLICY.exitCodes[sig])), `installTrapCleanup arms ${TRAP_SIGNAL_POLICY.signals.join(", ")} with no reraise, and a signal with no declared exit code is swallowed — the night neither releases the lock nor says why it stopped`);
  armSignalPolicy({ ...TRAP_SIGNAL_POLICY, steps: [release], onExit: release });
}

export async function startupGuard({ repoRoot, lockDir, afksyncPath, heartbeatMs, staleMs } = {}) {
  const root = repoRoot ?? resolve(import.meta.dirname, "..");
  const sync = afksyncPath ?? join(root, "bin", "lib", "afksync.sh");
  const lock = lockDir ?? join(root, ".sandcastle", "afk.lock");
  assert(typeof sync === "string" && sync.length > 0, `startupGuard runs the sync preflight at ${JSON.stringify(sync)}, and a path that is not the script exits on a preflight that never ran`);
  assert(typeof lock === "string" && lock.length > 0, `startupGuard takes the single-flight lock at ${JSON.stringify(lock)}, and an empty path lets two nights of the same checkout sync at once`);
  try {
    await execFileP("bash", [sync, "--preflight"], { cwd: root });
  } catch (e) {
    process.stderr.write(
      `AFK run refused: the sync preflight (bash ${sync} --preflight) failed:\n${(e?.stderr ?? "").trim() || e?.message}\n`,
    );
    process.exit(1);
  }
  const res = acquireLock({ lockDir: lock, repoDir: root, heartbeatMs, staleMs });
  if (!res.acquired) {
    process.stderr.write(res.message + "\n");
    process.exit(1);
  }
  installTrapCleanup(res.release);
  return res;
}
