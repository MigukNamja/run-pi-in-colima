/**
 * Seam: bin/lib/test/boundedrun.test.mjs — #1407's owner suite for the one bounded-command
 * primitive. A wedged child is killed at its deadline, a fast child's status passes through
 * unaltered, the watchdog leaves no sleeper behind, and the timeout flag is the caller's only
 * signal that the deadline — not the child — ended the run. No timeout(1) anywhere: the tools
 * dir carries the boring coreutils and nothing else.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const MODULE = join(ROOT, "bin", "lib", "boundedrun.sh");
const BORING_TOOLS = ["bash", "sh", "date", "sed", "cat", "printf", "mktemp", "rm", "mkdir", "dirname", "test"];

function findTool(name) {
  return (process.env.PATH || "").split(":").filter(Boolean).map((d) => join(d, name)).find((p) => existsSync(p)) ?? null;
}

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "boundedrun-"));
  const tools = join(dir, "tools");
  mkdirSync(tools, { recursive: true });
  mkdirSync(join(dir, "home"), { recursive: true });
  for (const t of BORING_TOOLS) {
    const real = findTool(t);
    if (!real) continue;
    try {
      symlinkSync(real, join(tools, t));
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
  const realSleep = findTool("sleep");
  assert.ok(realSleep, "this suite needs sleep(1) to stub");
  writeFileSync(
    join(tools, "sleep"),
    `#!/usr/bin/env bash\nprintf '%s %s\\n' "$$" "$*" >> "$SLEEP_LOG"\nexec ${JSON.stringify(realSleep)} "$@"\n`,
    { mode: 0o755 },
  );
  return {
    dir,
    sleepLog: join(dir, "sleep.log"),
    run: (script) =>
      spawnSync("bash", ["-c", `set -uo pipefail\nsource ${JSON.stringify(MODULE)}\n${script}`], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PATH: tools, HOME: join(dir, "home"), SLEEP_LOG: join(dir, "sleep.log") },
      }),
  };
}

const sleepPids = (h) =>
  existsSync(h.sleepLog)
    ? readFileSync(h.sleepLog, "utf8").split("\n").filter(Boolean).map((l) => Number(l.split(" ")[0]))
    : [];

test("a never-answering child is killed at its deadline instead of hanging the caller", () => {
  const h = harness();
  const started = Date.now();
  const r = h.run(`bounded_run "$PWD/out" 1 sleep 30\necho "rc=$?"`);
  const elapsed = Date.now() - started;
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rc=143/, "a killed child reports its signal status");
  assert.ok(elapsed < 10_000, `the caller returned in ${elapsed}ms, well inside the 30s the child asked for`);
});

test("a fast child's status passes through unaltered and its output lands in the caller's file", () => {
  const h = harness();
  const r = h.run(`bounded_run "$PWD/out" 10 printf 'hello\\n'\necho "rc=$?"`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /rc=0/);
  assert.equal(readFileSync(join(h.dir, "out"), "utf8"), "hello\n");
});

test("a failing child's status passes through unaltered", () => {
  const h = harness();
  assert.equal(h.run(`bounded_run "$PWD/out" 10 bash -c "exit 3"`).status, 3);
});

test("bounded_watchdog raises the timeout flag only when the deadline ends the run", () => {
  const h = harness();
  const wedged = h.run(`sleep 5 & wedged=$!; bounded_watchdog "$wedged" 1 "$PWD/flag"; wait "$wedged"; test -f "$PWD/flag" && echo timed-out`);
  assert.equal(wedged.status, 0, wedged.stderr);
  assert.match(wedged.stdout, /timed-out/, "a child that outlives the deadline raises the flag");
  const quick = h.run(`true & quick=$!; bounded_watchdog "$quick" 10 "$PWD/flag2"; wait "$quick"; echo done`);
  assert.equal(quick.status, 0, quick.stderr);
  assert.equal(existsSync(join(h.dir, "flag2")), false, "a child that finishes first leaves no flag behind");
});

test("no sleeper outlives the run — killing the watchdog takes its sleeper with it", () => {
  const h = harness();
  const r = h.run(`bounded_run "$PWD/out" 1 sleep 30\nsleep 2\necho done`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /done/);
  const alive = sleepPids(h).filter((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
  assert.deepEqual(alive, [], `no sleeper survives bounded_run (still alive: ${alive.join(", ") || "none"})`);
});

test("the primitive needs no timeout(1) on PATH", () => {
  const h = harness();
  assert.equal(existsSync(join(h.dir, "tools", "timeout")), false, "the tool dir must not carry timeout(1)");
  const r = h.run(`command -v timeout >/dev/null 2>&1 && echo leaked\nbounded_run "$PWD/out" 10 printf 'ok\\n'\ncat "$PWD/out"`);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /leaked/);
  assert.equal(readFileSync(join(h.dir, "out"), "utf8"), "ok\n");
});
