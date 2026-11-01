// afklock.test.mjs — the AFK single-flight lock (#189).
//
// The 2026-10-22 21:20 incident: a direct `.sandcastle/main.mts` invocation
// skipped bin/afk.sh, so the launcher's launch-time preflight never ran and a
// second run could sync concurrently with an interactive session's work in
// the same tree. #189's answer has two halves, both pinned here:
//
// 1. The shared preflight — main.mts execs `bash bin/lib/afksync.sh
//    --preflight` (the launcher's checks, ONE definition, never a TypeScript
//    reimplementation). Its behavior matrix lives in test/afksync.test.mjs
//    (git is the oracle); here it is pinned as WIRING: the module must exec
//    the CLI (structurally forbidden from growing its own git-state checks)
//    and main.mts must guard before run().
//
// 2. The single-flight lock on .sandcastle/afk.lock — mkdir-atomic (flock is
//    unreliable across the macOS/colima mount boundary and pid namespaces),
//    liveness by mtime heartbeat (never by pid — a container pid proves
//    nothing to a host reader), stale takeover after >= 5x the heartbeat
//    interval with a note naming the previous holder, release trapped on
//    every exit path a JS process has (exit / process.exit / uncaught
//    exception / unhandled rejection / SIGINT→130 / SIGTERM→143; SIGKILL is
//    the one uncovered path by design — staleness is its recovery, pinned as
//    the contrast row). The review's correctness case — a holder whose MAIN
//    thread is stalled in synchronous git work must keep heartbeating from
//    its worker thread, and a contender running the full threshold must NOT
//    take over — is exercised cross-process, for real.
//
// The module is plain ESM so this suite runs under bare node (no tsx), the
// same way the test suite runs. Timing-sensitive cases use injected
// heartbeat/stale intervals with wide margins; nothing sleeps on production
// defaults.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { acquireLock, currentHead, formatDuration, lockAgeMs, readHolder, refusalMessage, HEARTBEAT_MS_DEFAULT, STALE_MS_DEFAULT } from "../.sandcastle/afklock.mjs";

const MOD = resolve(import.meta.dirname, "..", ".sandcastle", "afklock.mjs");
const MAIN = resolve(import.meta.dirname, "..", ".sandcastle", "main.mts");
const SYNC = resolve(import.meta.dirname, "..", "bin", "lib", "afksync.sh");

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const wait4 = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); // sync pause without timers

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "afklock-test-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true }); // the lock's parent: main.mts creates it by living there
  // A real git repo: the holder line records git HEAD evidence.
  const g = (args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  g(["init", "-q", "-b", "main"]);
  g(["config", "user.email", "lk@test"]);
  g(["config", "user.name", "lk"]);
  writeFileSync(join(dir, "f.txt"), "one\n");
  g(["add", "f.txt"]);
  g(["commit", "-q", "-m", "seed"]);
  return { dir, head: g(["rev-parse", "HEAD"]).stdout.trim(), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function lockPath(dir) {
  return join(dir, ".sandcastle", "afk.lock");
}

function until(fn, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if (fn()) return true;
    wait4();
  }
  return false;
}

// A child that acquires the lock, installs the traps, then exercises one
// exit-path mode; spawned (not spawnSync'd) so the parent can deliver
// signals mid-flight.
function lockChild(dir, mode) {
  const script = [
    `import { acquireLock, installTrapCleanup } from ${JSON.stringify(MOD)};`,
    `import { spawnSync } from "node:child_process";`,
    `const r = acquireLock({`,
    `  lockDir: ${JSON.stringify(lockPath(dir))},`,
    `  repoDir: ${JSON.stringify(dir)},`,
    mode === "stalled" ? `  heartbeatMs: 100, staleMs: 500,` : `  heartbeatMs: 60000, staleMs: 600000,`,
    `});`,
    `if (!r.acquired) { console.error(r.message); process.exit(9); }`,
    `installTrapCleanup(r.release);`,
    mode === "normal" ? `process.exit(0);` :
    mode === "exitcode" ? `process.exit(3);` :
    mode === "uncaught" ? `throw new Error("boom");` :
    mode === "unhandled" ? `Promise.reject(new Error("rejection"));` :
    mode === "stalled" ? `spawnSync("sleep", ["1"]); process.exit(0);` :
    `setInterval(() => {}, 500); // park: the parent delivers a signal after confirming the lock exists`,
  ].join("\n");
  return spawn("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
}

function awaitExit(child) {
  return new Promise((res) =>
    child.on("exit", (code, signal) =>
      res({
        code,
        signal,
        stderr: (() => { try { return child.stderr.read()?.toString() ?? ""; } catch { return ""; } })(),
      }),
    ),
  );
}

test("defaults: heartbeat 5s, stale 30s = the >= 5x floor (the review's refinement)", () => {
  assert.equal(HEARTBEAT_MS_DEFAULT, 5000);
  assert.equal(STALE_MS_DEFAULT, 30000);
  assert.ok(STALE_MS_DEFAULT >= 5 * HEARTBEAT_MS_DEFAULT, "the staleness threshold is at least 5x the heartbeat — a 2x floor was the pre-review draft");
});

test("acquire: mkdir-atomic take, holder names hostname/started/HEAD/pid", () => {
  const h = fixture();
  try {
    const r = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    assert.equal(r.acquired, true);
    assert.ok(existsSync(lockPath(h.dir)), "the lock is a DIRECTORY");
    const holder = readHolder(lockPath(h.dir));
    assert.equal(holder.hostname, hostname());
    assert.ok(!Number.isNaN(Date.parse(holder.started)), "started is an ISO timestamp");
    assert.equal(holder.head, h.head, "the holder line records git HEAD — evidence, not a gate");
    assert.equal(holder.pid, process.pid);
    r.release();
    assert.equal(existsSync(lockPath(h.dir)), false, "release removes the lock");
  } finally {
    h.cleanup();
  }
});

test("release is idempotent (exit trap + explicit call must not fight)", () => {
  const h = fixture();
  try {
    const r = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    r.release();
    r.release();
    assert.equal(existsSync(lockPath(h.dir)), false);
  } finally {
    h.cleanup();
  }
});

test("refuse-while-held: the refusal names the lock, the holder's hostname/started/HEAD, the held age, and the remedy", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    assert.equal(b.acquired, false);
    const esc = lockPath(h.dir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(b.message, new RegExp(esc));
    assert.match(b.message, /single-flight lock/);
    assert.match(b.message, new RegExp(hostname().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(b.message, /at HEAD [0-9a-f]{40}/);
    assert.match(b.message, /held for \d+s/);
    assert.match(b.message, /wait for it to finish and re-run it/);
    assert.match(b.message, /takes over automatically/);
    a.release();
  } finally {
    h.cleanup();
  }
});

test("lockAgeMs: a vanished lock reads fresh (0), never stale", () => {
  const dir = mkdtempSync(join(tmpdir(), "afklock-age-"));
  try {
    assert.equal(lockAgeMs(join(dir, "nope")), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lockAgeMs: a future-dated mtime reads a POSITIVE age — the absolute difference (M11 precedent, #231)", () => {
  const dir = mkdtempSync(join(tmpdir(), "afklock-age-"));
  try {
    const lock = join(dir, "future-lock");
    mkdirSync(lock);
    const aheadMs = 600_000;
    const future = new Date(Date.now() + aheadMs);
    utimesSync(lock, future, future);
    const age = lockAgeMs(lock);
    assert.ok(age > 0, `a future mtime must not read negative (the #231 bug — signed difference), got ${age}`);
    assert.ok(age <= aheadMs, `now only advances past the write, got ${age}`);
    assert.ok(age > aheadMs - 1_000, `the absolute age tracks the full skew, got ${age}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stale takeover leaves a note naming the previous holder, for the human", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    // Simulate a dead holder: no heartbeat for longer than the threshold.
    utimesSync(lockPath(h.dir), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30000 });
    assert.equal(b.acquired, true, "a lock stale past the threshold is taken over");
    const note = JSON.parse(readFileSync(lockPath(h.dir) + ".stale-note.json", "utf8"));
    assert.ok(!Number.isNaN(Date.parse(note.takenOverAt)));
    assert.equal(note.previousHolder.hostname, hostname());
    assert.equal(note.previousHolder.head, h.head);
    assert.ok(!Number.isNaN(Date.parse(note.previousHolder.started)));
    b.release();
    a.release(); // idempotent no-op — the lock was stolen; must not delete b's lock
    assert.equal(existsSync(lockPath(h.dir)), false, "a stale-note does not keep the dir alive");
  } finally {
    h.cleanup();
  }
});

test("a backward clock step (future-dated heartbeat) never pins a dead lock fresh — the next launch takes it over (#231)", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: 60_000 });
    // The reproduced #231 state: the holder died, then the VM clock stepped
    // backwards — its last heartbeat mtime is 10 minutes AHEAD of the
    // contender's now. The signed age was −600000, staleness never tripped,
    // and every later launch refused "held for 0s" forever.
    utimesSync(lockPath(h.dir), new Date(Date.now() + 600_000), new Date(Date.now() + 600_000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30_000 });
    assert.equal(b.acquired, true, "skew past the staleness threshold is stale — takeover, not an eternal refusal");
    const note = JSON.parse(readFileSync(lockPath(h.dir) + ".stale-note.json", "utf8"));
    assert.equal(note.previousHolder.hostname, hostname());
    assert.ok(!Number.isNaN(Date.parse(note.previousHolder.started)));
    b.release();
    a.release(); // idempotent no-op — the lock was stolen; must not delete b's lock
  } finally {
    h.cleanup();
  }
});

test("small future skew (clock jitter under the threshold) still counts as held — the refusal reports a sane, non-negative age", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: 60_000 });
    utimesSync(lockPath(h.dir), new Date(Date.now() + 2_000), new Date(Date.now() + 2_000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30_000 });
    assert.equal(b.acquired, false, "a future offset inside the threshold is jitter, not staleness");
    assert.ok(b.ageMs >= 0, `the reported age never goes negative, got ${b.ageMs}`);
    assert.match(b.message, /held for 2s/, "the refusal renders the absolute age");
    assert.equal(existsSync(lockPath(h.dir) + ".stale-note.json"), false, "a refusal writes no note — the holder may be alive");
    a.release();
  } finally {
    h.cleanup();
  }
});

test("a live lock (fresh mtime) is NEVER taken over — the full-threshold contender refuses instead", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    // Age the mtime to just UNDER the threshold: a contender must still refuse.
    utimesSync(lockPath(h.dir), new Date(Date.now() - 20000), new Date(Date.now() - 20000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30000 });
    assert.equal(b.acquired, false, "under the threshold = held, not stale");
    assert.equal(existsSync(lockPath(h.dir) + ".stale-note.json"), false, "a refusal writes no note — the holder is alive");
    a.release();
  } finally {
    h.cleanup();
  }
});

test("release never deletes a lock that was stolen out from under its (stale) owner", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    // Someone else takes over after staleness, writing THEIR holder.
    utimesSync(lockPath(h.dir), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30000 });
    assert.equal(b.acquired, true);
    a.release(); // a's release must not remove b's live lock
    assert.equal(existsSync(lockPath(h.dir)), true, "the new holder's lock survives the old owner's release");
    b.release();
    assert.equal(existsSync(lockPath(h.dir)), false);
  } finally {
    h.cleanup();
  }
});

test("currentHead reads the repo's HEAD; a non-repo reads empty (evidence, not a gate)", () => {
  const h = fixture();
  try {
    assert.equal(currentHead(h.dir), h.head);
    const bare = mkdtempSync(join(tmpdir(), "afklock-bare-"));
    try {
      assert.equal(currentHead(bare), "");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  } finally {
    h.cleanup();
  }
});

test("formatDuration renders human ages for the refusal line", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(42_000), "42s");
  assert.equal(formatDuration(90_000), "1m30s");
  assert.equal(formatDuration(3_600_000), "1h");
  assert.equal(formatDuration(7_260_000), "2h1m");
});

test("refusalMessage: an unreadable holder still refuses, with the held age", () => {
  const m = refusalMessage({ lockDir: "/repo/.sandcastle/afk.lock", holder: null, ageMs: 5000, staleMs: 30000 });
  assert.match(m, /AFK run refused/);
  assert.match(m, /holder is unreadable/);
  assert.match(m, /held for 5s/);
  assert.match(m, /wait for it to finish and re-run it/);
});

test("review correctness case, cross-process: a holder stalled in synchronous main-thread work keeps heartbeating from its worker thread — the contender does NOT take over", async () => {
  const h = fixture();
  try {
    // The child acquires with heartbeat 100ms / stale 500ms, then blocks its
    // main thread in a synchronous sleep (the sync-git-work stand-in) for 1s
    // — two full staleness windows. The worker-thread heartbeat must keep
    // the mtime fresh the whole time: this process (the contender) must be
    // refused, and the mtime must visibly move while the child is stalled.
    // Both observations are made starvation-tolerant (the suite runs many
    // test processes in parallel): the refusal uses a contender staleMs far
    // above any plausible scheduling delay (takeover timing is separately
    // pinned by the stale-note test), and the mtime advance is POLLED for
    // across the child's whole stall — two point samples 300ms apart lose
    // to a loaded box, a 2.5s poll does not.
    const child = lockChild(h.dir, "stalled");
    const done = awaitExit(child);
    assert.ok(until(() => existsSync(lockPath(h.dir))), "the child never acquired");
    await sleep(300); // let the child reach its synchronous sleep before snapshotting the mtime
    const firstMtime = statSync(lockPath(h.dir)).mtimeMs;
    const contender = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30_000 });
    assert.equal(contender.acquired, false, "a stalled-but-heartbeating holder is never taken over");
    assert.match(contender.message, /single-flight lock/);
    let advanced = false;
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && existsSync(lockPath(h.dir))) {
      await sleep(50);
      if (statSync(lockPath(h.dir)).mtimeMs > firstMtime + 1) { advanced = true; break; }
    }
    assert.ok(advanced, "the heartbeat must refresh the mtime while the main thread is blocked");
    const r = await done;
    assert.equal(r.code, 0, `the stalled holder exits cleanly (stderr: ${r.stderr})`);
    assert.equal(existsSync(lockPath(h.dir)), false, "and releases on exit");
  } finally {
    h.cleanup();
  }
});

// --- startupGuard wiring ---------------------------------------------------------
// The guard is what main.mts calls: preflight first (the shared definition —
// a failure there relays the launcher's named repair and never acquires),
// then the lock. Exercised cross-process because the guard's refusal paths
// call process.exit.

const GUARD_CHILD_PREAMBLE = [
  `import { startupGuard } from ${JSON.stringify(MOD)};`,
  `await startupGuard({`,
  `  repoRoot: ${JSON.stringify("${REPO}")},`,
  `  lockDir: ${JSON.stringify("${LOCK}")},`,
  `  afksyncPath: ${JSON.stringify(SYNC)},`,
  `});`,
];

function guardChild(dir) {
  const script = GUARD_CHILD_PREAMBLE.join("\n")
    .replace("${REPO}", dir)
    .replace("${LOCK}", lockPath(dir));
  return spawnSync("node", ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 30000 });
}

test("startupGuard: clean repo — preflight passes, lock acquired, held while the guard's caller runs, released on exit", async () => {
  const h = fixture();
  try {
    // A child that guards, holds long enough to observe, exits 0.
    const script = [
      ...GUARD_CHILD_PREAMBLE,
      `import { spawnSync } from "node:child_process";`,
      `spawnSync("sleep", ["0.4"]); // the guard holds the lock here`,
      `process.exit(0);`,
    ].join("\n").replace("${REPO}", h.dir).replace("${LOCK}", lockPath(h.dir));
    const child = spawn("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
    const done = awaitExit(child);
    assert.ok(until(() => existsSync(lockPath(h.dir))), "the guard never acquired the lock");
    // The guard writes holder.json after creating the lock dir; under CI load
    // the two steps are observably apart (#229), so poll, don't assert cold.
    assert.ok(until(() => existsSync(join(lockPath(h.dir), "holder.json"))), "the holder line is on disk while held");
    const r = await done;
    assert.equal(r.code, 0, `stderr: ${r.stderr}`);
    assert.equal(existsSync(lockPath(h.dir)), false, "the exit trap released the lock");
  } finally {
    h.cleanup();
  }
});

test("startupGuard: dirty repo — the preflight's named repair is relayed, exit 1, no lock taken", () => {
  const h = fixture();
  try {
    writeFileSync(join(h.dir, "f.txt"), "one\ntwo\n"); // dirty the tracked file
    const r = guardChild(h.dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /sync preflight .* failed/);
    assert.match(r.stderr, /uncommitted changes/);
    assert.match(r.stderr, /commit or stash/, "the launcher's named repair, relayed verbatim — one definition of dirty");
    assert.equal(existsSync(lockPath(h.dir)), false, "a preflight refusal never acquires the lock");
  } finally {
    h.cleanup();
  }
});

test("startupGuard: a held lock refuses the second run with the holder's evidence, exit 1", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    const r = guardChild(h.dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /AFK run refused: another AFK run holds the single-flight lock/);
    assert.match(r.stderr, new RegExp(hostname().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    a.release();
  } finally {
    h.cleanup();
  }
});

// --- the trap matrix, cross-process --------------------------------------------
// Cleanup must cover every exit path a JS process has. Each mode runs a real
// child that acquires, installs the traps, then exits the named way; the
// parent pins the exit code and the lock's presence/absence. SIGKILL is the
// contrast row: the lock remains — pinned so the "uncovered by design" claim
// stays true, and so the staleness recovery is shown to succeed after it.

const TRAP_MODES = [
  { mode: "normal", code: 0, lockGone: true },
  { mode: "exitcode", code: 3, lockGone: true },
  { mode: "uncaught", code: 1, lockGone: true, stderr: /boom/ },
  { mode: "unhandled", code: 1, lockGone: true, stderr: /rejection/ },
  { mode: "sigint", code: 130, lockGone: true, signal: "SIGINT" },
  { mode: "sigterm", code: 143, lockGone: true, signal: "SIGTERM" },
  { mode: "sigkill", code: null, signal: "SIGKILL", lockGone: false },
];

for (const row of TRAP_MODES) {
  test(`trap cleanup: ${row.mode}${row.signal ? " (signalled)" : ""} — lock ${row.lockGone ? "released" : "left by design, staleness recovers"}`, async () => {
    const h = fixture();
    try {
      const child = lockChild(h.dir, row.mode);
      const done = awaitExit(child);
      if (row.signal) {
        // Parked child: it holds the lock until we deliver the signal. The
        // lock MUST be observable here — this is the held-state half of the
        // assertion, and for the parked modes it is race-free (the child
        // never exits on its own).
        assert.ok(until(() => existsSync(lockPath(h.dir))), `${row.mode}: the child never acquired the lock`);
        child.kill(row.signal);
      }
      const r = await done;
      if (row.code !== null) assert.equal(r.code, row.code, `${row.mode}: exit code (stderr: ${r.stderr})`);
      else assert.equal(r.signal, "SIGKILL", "the SIGKILL row pins the one uncovered path");
      if (row.stderr) assert.match(r.stderr, row.stderr);
      assert.equal(existsSync(lockPath(h.dir)), !row.lockGone, `${row.mode}: lock ${row.lockGone ? "must be released by the trap" : "must survive (no trap can run)"}`);
      if (!row.lockGone) {
        utimesSync(lockPath(h.dir), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
        const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30000 });
        assert.equal(b.acquired, true, "stale takeover is the SIGKILL recovery path");
        b.release();
      }
    } finally {
      h.cleanup();
    }
  });
}

// The instant-exit modes need no held-state observation: the trap's effect is
// the AFTER-state. A no-trap control pins the contrast — a lock survives a
// trapless death (the dir is not auto-removed), so lock-gone-after-exit can
// only mean the release trap ran.

const NOPID_GUARD = `if (!r.acquired) { console.error(r.message); process.exit(9); }`;

function noTrapChild(dir) {
  const script = [
    `import { acquireLock } from ${JSON.stringify(MOD)};`,
    `const r = acquireLock({`,
    `  lockDir: ${JSON.stringify(lockPath(dir))},`,
    `  repoDir: ${JSON.stringify(dir)},`,
    `  heartbeatMs: 60000, staleMs: 600000,`,
    `});`,
    NOPID_GUARD,
    `process.exit(0); // no trap — the dir must survive this death`,
  ].join("\n");
  return spawnSync("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
}

test("no-trap control: a trapless death leaves the lock behind (so lock-gone-after-exit proves the trap)", () => {
  const h = fixture();
  try {
    const r = noTrapChild(h.dir);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.equal(existsSync(lockPath(h.dir)), true, "without installTrapCleanup the lock dir survives process death");
  } finally {
    h.cleanup();
  }
});

// --- the wiring pins -------------------------------------------------------------
// The preflight must stay a CLI exec (ONE definition — the module is
// structurally forbidden from growing its own git-state checks), and
// main.mts must guard before run().

test("the guard execs the shared preflight CLI — never a TypeScript reimplementation", () => {
  const src = readFileSync(MOD, "utf8");
  assert.match(src, /--preflight/, "the module must invoke the afksync.sh CLI mode");
  assert.match(src, /execFile/, "the preflight must be exec'd, not re-derived");
  assert.doesNotMatch(src, /git status --porcelain/, "the dirty/mid-merge/detached/locked checks live in afksync.sh alone");
  assert.doesNotMatch(src, /MERGE_HEAD/, "same — mid-merge classification is the launcher's module's job");
});

test("main.mts wiring: the import exists and the guard runs before the queue loop", () => {
  const src = readFileSync(MAIN, "utf8");
  const guardAt = src.indexOf("await startupGuard(");
  // #260 made main.mts a thin launcher: run() is passed INTO runQueue (the
  // queue loop owns the per-session boundary) — the anchor is the loop call.
  const runAt = src.indexOf("const queueResult = await runQueue({");
  assert.ok(src.includes('from "./afklock.mjs"'), "main.mts must import the lock module");
  assert.ok(guardAt > -1, "main.mts must call startupGuard");
  assert.ok(runAt > -1, "main.mts must still launch the queue loop");
  assert.ok(guardAt < runAt, "the guard (shared preflight + single-flight lock) must run BEFORE the queue loop — the incident hole was the skipped launcher preflight");
  assert.match(src, /repoRoot: resolve\(import\.meta\.dirname, "\.\."\)/, "the guard is pinned to the repo root so the preflight's git calls land in the right tree");
});
