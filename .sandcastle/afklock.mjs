// afklock.mjs — the AFK single-flight lock (#189).
//
// The 2026-10-22 21:20 incident was a direct `.sandcastle/main.mts`
// invocation: it skipped `bin/afk.sh`, so the launcher's launch-time
// preflight never ran and a second run could sync concurrently with an
// interactive session's work in the same tree. This module is the
// runner-side half of the answer — a launch-time guard main.mts runs before
// run() — with two halves that mirror the launcher:
//
// 1. The shared sync preflight: `bash bin/lib/afksync.sh --preflight` is
//    exec'd with the repo root as cwd. It is the launcher's checks, not a
//    TypeScript reimplementation — launcher and runner share ONE definition
//    of dirty / mid-merge / detached / locked, so the two can never drift.
//    A non-zero preflight (its named repair is on stderr) refuses with exit 1.
//
// 2. The single-flight lock on `.sandcastle/afk.lock`: a DIRECTORY, acquired
//    by mkdir — atomic on every filesystem the repo lives on, including the
//    virtfs/bind-mount boundary where advisory locks (flock) are unreliable
//    between the macOS host and the colima VM, and across pid namespaces.
//    `holder.json` names the holder (hostname, ISO start, git HEAD, pid —
//    the pid is informational: a container pid proves nothing to a host
//    reader, so liveness is never inferred from it). Liveness is the mtime
//    heartbeat instead: the holder touches the lock dir's mtime every few
//    seconds from a WORKER THREAD — an independent event loop, so a main
//    thread stalled in synchronous git work (afksync's sync-heavy paths
//    shell out synchronously) still refreshes the lock, and a contender
//    never takes over a live but slow holder. A contender sees the lock as
//    stale after >= 5x the heartbeat interval with no refresh, takes over,
//    and leaves `.sandcastle/afk.lock.stale-note.json` naming the previous
//    holder for the human. The staleness age is an ABSOLUTE difference (the
//    herdr-working.mjs M11 precedent, #231): a backward clock step — colima
//    suspend / snapshot-restore — after the holder died leaves the mtime in
//    the future, a signed age read negative and the dead lock was refused
//    forever; with abs, skew past the threshold is stale, small jitter stays
//    fresh. A takeover loser re-races the mkdir; whoever loses reads the
//    fresh holder and refuses.
//
//    The pid-alive check was explicitly rejected by the #189 work order
//    (cross-namespace pid reuse makes it a lie); the stale threshold being
//    >= 5x the heartbeat is the review's floor — a holder five refresh
//    windows silent is dead, one silent window is just slow.
//
// Cleanup covers every exit path a JS process has: process "exit" fires on
// normal exit, process.exit(), and the default uncaughtException /
// unhandledRejection teardown; SIGINT/SIGTERM get explicit handlers that
// release and exit 130/143 (matching bin/afk.sh's interrupt passthrough —
// the launcher relays the child's signal exit code). SIGKILL is the one
// uncovered path, by design: the lock goes stale and the next launch takes
// over. A release is also defensive about ownership: it removes the dir only
// if its holder.json still reads as OURS — if the lock was stolen (stale
// takeover) we must not delete the new holder's lock out from under them.
//
// Plain ESM with zero dependencies: imported by main.mts (through tsx) and
// by test/afklock.test.mjs (bare node) alike.

import { execFile as execFileCb, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { hostname } from "node:os";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";

const execFileP = promisify(execFileCb);

export const HEARTBEAT_MS_DEFAULT = 5_000;
// >= 5x the heartbeat (the #189 review's floor): at the default cadence a
// dead holder is taken over after 30s; a live holder is never mistaken —
// five refresh windows of silence with a worker-thread refresher means dead.
export const STALE_MS_DEFAULT = 30_000;

const HOLDER_FILE = "holder.json";
const NOTE_SUFFIX = ".stale-note.json";

// The heartbeat runs in a worker thread on its own event loop, so it keeps
// firing while the main thread is blocked in synchronous work (the #189
// review's correctness requirement). unref'd: the heartbeat must never hold
// the process open; release() terminates it explicitly. The worker's eval
// script is ESM (Node ≥22 defaults worker eval to ESM — require is undefined
// there), so it imports through await import(); top-level await is available.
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

// Best-effort HEAD read — the holder line is evidence, not a gate; an
// un-readable HEAD (provisioning race, bare dir) records the empty string
// and the refusal renders "(unknown)".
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

export function readHolder(lockDir) {
  try {
    return JSON.parse(readFileSync(join(lockDir, HOLDER_FILE), "utf8"));
  } catch {
    return null;
  }
}

// The age is an ABSOLUTE difference — the herdr-working.mjs M11 precedent
// (#43), same defect class, fixed here by #231: a signed `now - mtime` made a
// future-dated mtime read as a NEGATIVE age, so the staleness comparison
// never tripped and a dead lock was refused forever ("held for 0s") — the
// holder's clock steps backwards past a contender's `now` whenever the
// colima VM suspends or restores a snapshot after the holder died. With abs
// the skew is symmetric: a small future offset (clock jitter) still reads
// fresh, a future offset past the staleness threshold reads stale and the
// next launch takes the dead lock over.
export function lockAgeMs(lockDir, now = Date.now()) {
  try {
    return Math.abs(now - statSync(lockDir).mtimeMs);
  } catch {
    return 0; // vanished between the mkdir race and this read — treat as fresh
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

// The refusal names the holder with the same evidence line the launcher's
// sync-failure guide uses (hostname, started, HEAD), the held age, and the
// remedy — wait, or let it go stale. Tier 1: verdict + action.
export function refusalMessage({ lockDir, holder, ageMs, staleMs }) {
  const tail = `Only one AFK run may sync at a time — wait for it to finish and re-run it. A dead lock goes stale (no heartbeat for ${Math.round(staleMs / 1000)}s) and the next launch takes over automatically.`;
  if (holder) {
    return `AFK run refused: another AFK run holds the single-flight lock ${lockDir} — started ${holder.started} on ${holder.hostname} at HEAD ${holder.head || "(unknown)"}, held for ${formatDuration(ageMs)}. ${tail}`;
  }
  return `AFK run refused: ${lockDir} exists but its holder is unreadable (held for ${formatDuration(ageMs)}). ${tail}`;
}

// Try to take the lock. Returns { acquired: true, holder, release } or
// { acquired: false, holder, ageMs, message }. `now` is injectable for tests.
export function acquireLock({ lockDir, repoDir, heartbeatMs = HEARTBEAT_MS_DEFAULT, staleMs = STALE_MS_DEFAULT, now = new Date() } = {}) {
  const startedAt = now instanceof Date ? now : new Date(now);
  const tryMkdir = () => {
    try {
      mkdirSync(lockDir);
      return true;
    } catch (e) {
      if (e?.code === "EEXIST") return false;
      throw e; // real fs trouble is not a "held" verdict
    }
  };

  for (let round = 0; round < 2; round++) {
    if (tryMkdir()) {
      const holder = {
        hostname: hostname(),
        started: startedAt.toISOString(),
        head: repoDir ? currentHead(repoDir) : "",
        pid: process.pid, // informational only — never a liveness signal
      };
      writeFileSync(join(lockDir, HOLDER_FILE), JSON.stringify(holder) + "\n");
      const stopHeartbeat = startHeartbeat(lockDir, heartbeatMs);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        stopHeartbeat();
        try {
          // Ownership check: if the lock was stolen (stale takeover) and now
          // names a NEW holder, leave it alone — deleting it would un-lock a
          // run that is genuinely holding it.
          const cur = readHolder(lockDir);
          if (cur && cur.pid === holder.pid && cur.started === holder.started) {
            rmSync(lockDir, { recursive: true, force: true });
          }
        } catch {
          // best-effort: a lock we cannot prove ours is left for stale takeover
        }
      };
      return { acquired: true, holder, release };
    }
    // Held. Stale takeover, or refuse with the holder's evidence.
    const ageMs = lockAgeMs(lockDir, startedAt.getTime());
    if (ageMs >= staleMs) {
      const previous = readHolder(lockDir);
      try {
        rmSync(lockDir, { recursive: true, force: true });
      } catch {
        // vanished under us — the loop re-races the mkdir either way
      }
      try {
        writeFileSync(
          lockDir + NOTE_SUFFIX,
          JSON.stringify({ takenOverAt: new Date(startedAt.getTime()).toISOString(), previousHolder: previous }, null, 2) + "\n",
        );
      } catch {
        // the note is evidence, not a gate
      }
      continue; // re-race the mkdir; a loser re-reads the fresh holder below
    }
    const holder = readHolder(lockDir);
    return {
      acquired: false,
      holder,
      ageMs,
      message: refusalMessage({ lockDir, holder, ageMs, staleMs }),
    };
  }
  // Both rounds lost the mkdir race (another contender took over between our
  // rm and our mkdir). Read whatever holds it now and refuse on the truth.
  const holder = readHolder(lockDir);
  const ageMs = lockAgeMs(lockDir, startedAt.getTime());
  return {
    acquired: false,
    holder,
    ageMs,
    message: refusalMessage({ lockDir, holder, ageMs, staleMs }),
  };
}

// Wire release onto every exit path a JS process has (see the module header).
export function installTrapCleanup(release) {
  process.on("exit", release);
  const onSignal = (code) => {
    release();
    process.exit(code); // re-enters "exit" -> release() again; idempotent
  };
  process.on("SIGINT", () => onSignal(130));
  process.on("SIGTERM", () => onSignal(143));
}

// The runner's launch-time guard (#189): the shared preflight exec'd first —
// a non-zero exit there is the preflight's named repair on stderr, relayed
// with our verdict — then the single-flight lock, whose refusal names the
// holder. Refusals exit 1 and never reach run().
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
