import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { acquireLock, currentHead, formatDuration, lockAgeMs, readHolder, refusalMessage, HEARTBEAT_MS_DEFAULT, STALE_MS_DEFAULT } from "../src/afklock.mjs";
import { renderedEntryPath } from "../../test/lib/renderedentry.mjs";

const MOD = resolve(import.meta.dirname, "..", "src", "afklock.mjs");
const MAIN = renderedEntryPath("main.mts");
const SYNC = resolve(import.meta.dirname, "..", "..", "bin", "lib", "afksync.sh");

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const wait4 = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "afklock-test-"));
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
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
    `if (process.env.LOCK_CHILD_READY) (await import("node:fs")).writeFileSync(process.env.LOCK_CHILD_READY, "ready");`,
    mode === "normal" ? `process.exit(0);` :
    mode === "exitcode" ? `process.exit(3);` :
    mode === "uncaught" ? `throw new Error("boom");` :
    mode === "unhandled" ? `Promise.reject(new Error("rejection"));` :
    mode === "stalled" ? `spawnSync("sleep", ["1"]); process.exit(0);` :
    `setInterval(() => {}, 500); // park: the parent delivers a signal after confirming the lock exists`,
  ].join("\n");
  return spawn("node", ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, LOCK_CHILD_READY: join(dir, "child-ready") },
  });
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
    utimesSync(lockPath(h.dir), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30000 });
    assert.equal(b.acquired, true, "a lock stale past the threshold is taken over");
    const note = JSON.parse(readFileSync(lockPath(h.dir) + ".stale-note.json", "utf8"));
    assert.ok(!Number.isNaN(Date.parse(note.takenOverAt)));
    assert.equal(note.previousHolder.hostname, hostname());
    assert.equal(note.previousHolder.head, h.head);
    assert.ok(!Number.isNaN(Date.parse(note.previousHolder.started)));
    b.release();
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), false, "a stale-note does not keep the dir alive");
  } finally {
    h.cleanup();
  }
});

test("a backward clock step (future-dated heartbeat) never pins a dead lock fresh — the next launch takes it over (#231)", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, heartbeatMs: 60_000 });
    utimesSync(lockPath(h.dir), new Date(Date.now() + 600_000), new Date(Date.now() + 600_000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30_000 });
    assert.equal(b.acquired, true, "skew past the staleness threshold is stale — takeover, not an eternal refusal");
    const note = JSON.parse(readFileSync(lockPath(h.dir) + ".stale-note.json", "utf8"));
    assert.equal(note.previousHolder.hostname, hostname());
    assert.ok(!Number.isNaN(Date.parse(note.previousHolder.started)));
    b.release();
    a.release();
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
    utimesSync(lockPath(h.dir), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
    const b = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir, staleMs: 30000 });
    assert.equal(b.acquired, true);
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), true, "the new holder's lock survives the old owner's release");
    const successor = readHolder(lockPath(h.dir));
    assert.equal(successor.pid, b.holder.pid, "the surviving lock is still the successor's holder record");
    assert.equal(successor.started, b.holder.started, "the surviving holder's start stamp is untouched");
    assert.equal(existsSync(lockPath(h.dir) + ".stale-note.json"), true, "the takeover note survives too");
    const siblings = readdirSync(join(lockPath(h.dir), "..")).filter((n) => n.startsWith("afk.lock"));
    assert.deepEqual(siblings.sort(), ["afk.lock", "afk.lock.stale-note.json"], "the release take left no stray aside dir behind — it renamed the successor's lock back");
    b.release();
    assert.equal(existsSync(lockPath(h.dir)), false, "the restored lock still functions: the successor's own release removes it");
  } finally {
    h.cleanup();
  }
});

test("release after the lock dir already vanished is a silent no-op — no dir is recreated", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    rmSync(lockPath(h.dir), { recursive: true, force: true });
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), false);
    const siblings = readdirSync(join(lockPath(h.dir), "..")).filter((n) => n.startsWith("afk.lock"));
    assert.deepEqual(siblings, [], "a release of a vanished lock takes nothing and leaves nothing");
  } finally {
    h.cleanup();
  }
});

test("release with an unreadable holder record never deletes the dir — ownership unprovable, removal refused", () => {
  const h = fixture();
  try {
    const a = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    writeFileSync(join(lockPath(h.dir), "holder.json"), "{corrupt");
    a.release();
    assert.equal(existsSync(lockPath(h.dir)), true, "a holder the release cannot prove is its own is never removed");
    assert.equal(readHolder(lockPath(h.dir)), null);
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
    const child = lockChild(h.dir, "stalled");
    const done = awaitExit(child);
    assert.ok(until(() => existsSync(lockPath(h.dir))), "the child never acquired");
    await sleep(300);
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
    const script = [
      ...GUARD_CHILD_PREAMBLE,
      `import { spawnSync } from "node:child_process";`,
      `spawnSync("sleep", ["0.4"]); // the guard holds the lock here`,
      `process.exit(0);`,
    ].join("\n").replace("${REPO}", h.dir).replace("${LOCK}", lockPath(h.dir));
    const child = spawn("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
    const done = awaitExit(child);
    assert.ok(until(() => existsSync(lockPath(h.dir))), "the guard never acquired the lock");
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
    writeFileSync(join(h.dir, "f.txt"), "one\ntwo\n");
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
        assert.ok(
          until(() => existsSync(join(h.dir, "child-ready"))),
          `${row.mode}: the child never finished acquiring the lock AND installing the trap — a signal delivered before installTrapCleanup runs cannot be caught, so the row measures the trap, not the gap`,
        );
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
  const runAt = src.indexOf("queueResult = await runQueue({");
  assert.ok(src.includes('from "./afklock.mjs"'), "main.mts must import the lock module");
  assert.ok(guardAt > -1, "main.mts must call startupGuard");
  assert.ok(runAt > -1, "main.mts must still launch the queue loop");
  assert.ok(guardAt < runAt, "the guard (shared preflight + single-flight lock) must run BEFORE the queue loop — the incident hole was the skipped launcher preflight");
  assert.match(src, /repoRoot: resolve\(import\.meta\.dirname, "\.\."\)/, "the guard is pinned to the repo root so the preflight's git calls land in the right tree");
});

test("#483 acquireFreshTake: a non-EEXIST mkdir failure is a crash, not a refusal", () => {
  const h = fixture();
  try {
    writeFileSync(join(h.dir, "just-a-file"), "x\n");
    assert.throws(() => acquireLock({ lockDir: join(h.dir, "just-a-file", "afk.lock"), repoDir: h.dir }), /ENOTDIR/);
  } finally {
    h.cleanup();
  }
});

test("#529 acquireLock: a dangling lock symlink refuses after both take attempts fail — the final unreadable-holder refusal", () => {
  const h = fixture();
  try {
    symlinkSync(join(h.dir, "gone-lock-target"), lockPath(h.dir));
    const r = acquireLock({ lockDir: lockPath(h.dir), repoDir: h.dir });
    assert.equal(r.acquired, false, "the symlink exists to mkdir, so both fresh takes lose");
    assert.equal(r.holder, null, "no holder is nameable — the link points at nothing");
    assert.match(r.message, /holder is unreadable/);
    assert.match(r.message, /held for 0s/);
    assert.equal(lstatSync(lockPath(h.dir)).isSymbolicLink(), true, "nothing was acquired, so nothing was removed — the dangling link survives");
    assert.equal(existsSync(`${lockPath(h.dir)}.stale-note.json`), false, "no stale note is written — there was no stale holder to record");
  } finally {
    h.cleanup();
  }
});
