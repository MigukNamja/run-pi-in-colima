import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { acquireLock } from "../../src/afklock.mjs";
import { lockFixture, lockPath, MOD, sleep, until, lockChild, awaitExit } from "./afklock-kit.mjs";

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
    const h = lockFixture();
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

function hangupChild(dir, ready, stderrProbe) {
  const script = [
    `import { writeFileSync } from "node:fs";`,
    `import { acquireLock, installTrapCleanup } from ${JSON.stringify(MOD)};`,
    `const r = acquireLock({`,
    `  lockDir: ${JSON.stringify(lockPath(dir))},`,
    `  repoDir: ${JSON.stringify(dir)},`,
    `  heartbeatMs: 60000, staleMs: 600000,`,
    `});`,
    `if (!r.acquired) process.exit(9);`,
    `process.on("SIGHUP", () => {`,
    `  let dead = false;`,
    `  try { writeFileSync(2, " "); } catch { dead = true; }`,
    `  writeFileSync(${JSON.stringify(stderrProbe)}, dead ? "dead" : "live");`,
    `});`,
    `installTrapCleanup(r.release);`,
    `writeFileSync(${JSON.stringify(ready)}, "ready");`,
    `setInterval(() => {}, 500);`,
  ].join("\n");
  const child = spawn("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
  child.stdio[2].destroy();
  return child;
}

test("trap cleanup: sighup — a hangup with a dead stderr releases the lock and exits 129", async () => {
  const h = lockFixture();
  try {
    const ready = join(h.dir, "child-ready");
    const stderrProbe = join(h.dir, "child-stderr");
    const child = hangupChild(h.dir, ready, stderrProbe);
    assert.ok(
      until(() => existsSync(ready)),
      "sighup: the child never acquired the lock AND armed the trap — a signal delivered before installTrapCleanup runs measures the gap, not the fix",
    );
    await sleep(50);
    child.kill("SIGHUP");
    const r = await awaitExit(child);
    assert.equal(r.code, 129, `sighup: a hangup exits 128 + SIGHUP explicitly (stderr: ${r.stderr})`);
    assert.equal(
      readFileSync(stderrProbe, "utf8"),
      "dead",
      "sighup: the hangup must arrive with a dead stderr or the row proves nothing about a hangup; probe it inside the handler because the parent only signals after the read end is gone",
    );
    assert.equal(existsSync(lockPath(h.dir)), false, "sighup: the lock must be released by the trap, even with the tty gone");
  } finally {
    h.cleanup();
  }
});

const CLOSED_STDERR_MODES = [
  { mode: "closed-stderr-sighup", signal: "SIGHUP", code: 129 },
  { mode: "closed-stderr-sigint", signal: "SIGINT", code: 130 },
  { mode: "closed-stderr-sigterm", signal: "SIGTERM", code: 143 },
];

function closedStderrChild(dir, ready) {
  const script = [
    `import { closeSync, writeFileSync } from "node:fs";`,
    `import { acquireLock, installTrapCleanup } from ${JSON.stringify(MOD)};`,
    `closeSync(2);`,
    `const r = acquireLock({`,
    `  lockDir: ${JSON.stringify(lockPath(dir))},`,
    `  repoDir: ${JSON.stringify(dir)},`,
    `  heartbeatMs: 60000, staleMs: 600000,`,
    `});`,
    `if (!r.acquired) process.exit(9);`,
    `installTrapCleanup(r.release);`,
    `writeFileSync(${JSON.stringify(ready)}, "ready");`,
    `setInterval(() => {}, 500);`,
  ].join("\n");
  return spawn("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
}

for (const row of CLOSED_STDERR_MODES) {
  test(`trap cleanup: ${row.mode} — a trapped ${row.signal} on a process launched with fd 2 closed releases the lock and exits ${row.code}, never by signal`, async () => {
    const h = lockFixture();
    try {
      const ready = join(h.dir, "child-ready");
      const child = closedStderrChild(h.dir, ready);
      assert.ok(
        until(() => existsSync(ready)),
        `${row.mode}: the child never acquired the lock AND armed the trap — a signal delivered before installTrapCleanup runs measures the gap, not the fix`,
      );
      child.kill(row.signal);
      const r = await awaitExit(child);
      assert.equal(r.signal, null, `${row.mode}: a trapped signal must never end the process by signal (SIGABRT on the final exit is the #1745 failure)`);
      assert.equal(r.code, row.code, `${row.mode}: the declared exit code must survive the closed stderr (got signal ${r.signal})`);
      assert.equal(existsSync(lockPath(h.dir)), false, `${row.mode}: the lock must be released by the trap even with fd 2 closed`);
    } finally {
      h.cleanup();
    }
  });
}
