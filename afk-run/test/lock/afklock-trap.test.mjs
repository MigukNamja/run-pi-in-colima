import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { acquireLock } from "../../src/afklock.mjs";
import { fixture, lockPath, until, lockChild, awaitExit } from "./afklock-kit.mjs";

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
