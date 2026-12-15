import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderedEntryPath } from "../../../harness/lib/renderedentry.mjs";
import { spawnBackstopMs } from "../../../harness/lib/spawnbackstop.mjs";

export const MOD = resolve(import.meta.dirname, "..", "..", "src", "afklock.mjs");
export const MAIN = renderedEntryPath("main.mts");
export const SYNC = resolve(import.meta.dirname, "..", "..", "..", "bin", "lib", "afksync.sh");

export const wait4 = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);

export function lockFixture() {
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

export function lockPath(dir) {
  return join(dir, ".sandcastle", "afk.lock");
}

export const CLOCK_MS = 1_700_000_000_000;
export const CLOCK = new Date(CLOCK_MS);
export const AFTER_MS = CLOCK_MS + 60_000;

export function agedLock(dir, atMs) {
  const when = new Date(atMs);
  utimesSync(lockPath(dir), when, when);
}

export function until(fn, tries = 40) {
  for (let i = 0; i < tries; i++) {
    if (fn()) return true;
    wait4();
  }
  return false;
}

const NOPID_GUARD = `if (!r.acquired) { console.error(r.message); process.exit(9); }`;

export function lockChild(dir, mode) {
  const closedStderr = mode.startsWith("closed-stderr");
  const script = [
    `import { acquireLock, installTrapCleanup } from ${JSON.stringify(MOD)};`,
    ...(closedStderr ? [`import { closeSync } from "node:fs";`, `closeSync(2);`] : [`import { spawnSync } from "node:child_process";`]),
    `const r = acquireLock({`,
    `  lockDir: ${JSON.stringify(lockPath(dir))},`,
    `  repoDir: ${JSON.stringify(dir)},`,
    mode === "stalled" ? `  heartbeatMs: 100, staleMs: 500,` : `  heartbeatMs: 60000, staleMs: 600000,`,
    `});`,
    closedStderr ? `if (!r.acquired) process.exit(9);` : NOPID_GUARD,
    `installTrapCleanup(r.release);`,
    `if (process.env.LOCK_CHILD_READY) (await import("node:fs")).writeFileSync(process.env.LOCK_CHILD_READY, "ready");`,
    mode === "normal" ? `process.exit(0);` :
    mode === "exitcode" ? `process.exit(3);` :
    mode === "uncaught" ? `throw new Error("boom");` :
    mode === "unhandled" ? `Promise.reject(new Error("rejection"));` :
    mode === "stalled" ? `spawnSync("sleep", ["1"]); process.exit(0);` :
    `setInterval(() => {}, 500); // park: the parent delivers a signal after confirming the lock exists`,
  ];
  return nodeChild(script, { LOCK_CHILD_READY: join(dir, "child-ready") });
}

export function nodeChild(script, env = {}) {
  return spawn("node", ["--input-type=module", "-e", script.join("\n")], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

export function awaitExit(child) {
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

export const GUARD_CHILD_PREAMBLE = [
  `import { startupGuard } from ${JSON.stringify(MOD)};`,
  `await startupGuard({`,
  `  repoRoot: ${JSON.stringify("${REPO}")},`,
  `  lockDir: ${JSON.stringify("${LOCK}")},`,
  `  afksyncPath: ${JSON.stringify(SYNC)},`,
  `});`,
];

export function guardChild(dir) {
  const script = GUARD_CHILD_PREAMBLE.join("\n")
    .replace("${REPO}", dir)
    .replace("${LOCK}", lockPath(dir));
  return spawnSync("node", ["--input-type=module", "-e", script], { encoding: "utf8", timeout: spawnBackstopMs() });
}

export function lockAcquireLines(dir) {
  return [
    `import { acquireLock } from ${JSON.stringify(MOD)};`,
    `const r = acquireLock({`,
    `  lockDir: ${JSON.stringify(lockPath(dir))},`,
    `  repoDir: ${JSON.stringify(dir)},`,
    `  heartbeatMs: 60000, staleMs: 600000,`,
    `});`,
  ];
}

export function noTrapChild(dir) {
  const script = [...lockAcquireLines(dir), NOPID_GUARD, `process.exit(0); // no trap — the dir must survive this death`].join("\n");
  return spawnSync("node", ["--input-type=module", "-e", script], { encoding: "utf8" });
}
