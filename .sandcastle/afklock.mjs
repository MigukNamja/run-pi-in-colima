
import { execFile as execFileCb, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { hostname } from "node:os";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";

const execFileP = promisify(execFileCb);

export const HEARTBEAT_MS_DEFAULT = 5_000;
export const STALE_MS_DEFAULT = 30_000;

const HOLDER_FILE = "holder.json";
const NOTE_SUFFIX = ".stale-note.json";
const TAKE_RANDOM_BYTES = 4;

const WORKER_SRC = `
const { utimesSync } = await import("node:fs");
const { workerData } = await import("node:worker_threads");
const touch = () => { try { const t = new Date(); utimesSync(workerData.dir, t, t); } catch {} };
touch();
setInterval(touch, workerData.intervalMs);
`;

function startHeartbeat(dir, intervalMs) {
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
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function takeDir(lockDir, tag) {
  const aside = `${lockDir}.${tag}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 2 + TAKE_RANDOM_BYTES)}`;
  try {
    renameSync(lockDir, aside);
    return aside;
  } catch {
    return null;
  }
}

export function readHolder(lockDir) {
  try {
    return JSON.parse(readFileSync(join(lockDir, HOLDER_FILE), "utf8"));
  } catch {
    return null;
  }
}

export function lockAgeMs(lockDir, now = Date.now()) {
  try {
    return Math.abs(now - statSync(lockDir).mtimeMs);
  } catch {
    return 0;
  }
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return rs ? `${m}m${rs}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}h${rm}m` : `${h}h`;
}

export function refusalMessage({ lockDir, holder, ageMs, staleMs }) {
  const tail = `Only one AFK run may sync at a time — wait for it to finish and re-run it. A dead lock goes stale (no heartbeat for ${Math.round(staleMs / 1000)}s) and the next launch takes over automatically.`;
  if (holder) {
    return `AFK run refused: another AFK run holds the single-flight lock ${lockDir} — started ${holder.started} on ${holder.hostname} at HEAD ${holder.head || "(unknown)"}, held for ${formatDuration(ageMs)}. ${tail}`;
  }
  return `AFK run refused: ${lockDir} exists but its holder is unreadable (held for ${formatDuration(ageMs)}). ${tail}`;
}

function acquireRefusal(lockDir, startedAt, staleMs) {
  const holder = readHolder(lockDir);
  const ageMs = lockAgeMs(lockDir, startedAt.getTime());
  return {
    acquired: false,
    holder,
    ageMs,
    message: refusalMessage({ lockDir, holder, ageMs, staleMs }),
  };
}

function createLockDir(lockDir) {
  try {
    mkdirSync(lockDir);
  } catch (e) {
    if (e?.code === "EEXIST") return false;
    throw e;
  }
  return true;
}

function holderIsOurs(taken, holder) {
  const cur = readHolder(taken);
  if (!cur) return false;
  return cur.pid === holder.pid && cur.started === holder.started;
}

function restoreTakenDir(taken, lockDir) {
  try {
    renameSync(taken, lockDir);
  } catch {
  }
}

function releaseFreshTake(lockDir, holder) {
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
    if (released) return;
    released = true;
    stopHeartbeat();
    releaseFreshTake(lockDir, holder);
  };
  return { acquired: true, holder, release };
}

function acquireStaleTake(lockDir, startedAt) {
  const aside = takeDir(lockDir, "stale");
  if (!aside) return;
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
}

export function acquireLock({ lockDir, repoDir, heartbeatMs = HEARTBEAT_MS_DEFAULT, staleMs = STALE_MS_DEFAULT, now = new Date() } = {}) {
  const startedAt = now instanceof Date ? now : new Date(now);
  for (let round = 0; round < 2; round++) {
    const fresh = acquireFreshTake(lockDir, { repoDir, heartbeatMs }, startedAt);
    if (fresh) return fresh;
    const ageMs = lockAgeMs(lockDir, startedAt.getTime());
    if (ageMs >= staleMs) {
      acquireStaleTake(lockDir, startedAt);
      continue;
    }
    return acquireRefusal(lockDir, startedAt, staleMs);
  }
  return acquireRefusal(lockDir, startedAt, staleMs);
}

export function installTrapCleanup(release) {
  process.on("exit", release);
  const onSignal = (code) => {
    release();
    process.exit(code);
  };
  process.on("SIGINT", () => onSignal(130));
  process.on("SIGTERM", () => onSignal(143));
}

export async function startupGuard({ repoRoot, lockDir, afksyncPath, heartbeatMs, staleMs } = {}) {
  const root = repoRoot ?? resolve(import.meta.dirname, "..");
  const sync = afksyncPath ?? join(root, "bin", "lib", "afksync.sh");
  const lock = lockDir ?? join(root, ".sandcastle", "afk.lock");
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
