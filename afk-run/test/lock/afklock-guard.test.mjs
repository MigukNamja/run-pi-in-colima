import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { acquireLock } from "../../src/afklock.mjs";
import { GUARD_CHILD_PREAMBLE, sleep, lockFixture, lockPath, until, awaitExit, guardChild } from "./afklock-kit.mjs";

test("startupGuard: clean repo — preflight passes, lock acquired, held while the guard's caller runs, released on exit", async () => {
  const h = lockFixture();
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
  const h = lockFixture();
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
  const h = lockFixture();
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
