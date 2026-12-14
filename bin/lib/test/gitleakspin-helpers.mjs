/**
 * Seam: bin/lib/test/gitleakspin-helpers.mjs — the pin-freshness probe's module fixtures: the
 * canonical MODULE path and BASH, the cache path/NOW/noticeLine vocabulary, resolveCmd
 * and the boring-coreutils tool dir (no gh, no curl, no timeout(1)), moduleHarness's
 * scrubbed-PATH runner over the shipped copy, and the seedCache/cacheBody/logLines cache
 * spies the module and launcher families share.
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..", "..");
const MODULE = resolve(ROOT, "bin", "lib", "gitleakspin.sh");

const BASH = resolveCmd("bash");

const CACHE_REL = join(".sandcastle", ".gitleaks-release-check");
const FIXED_EPOCH = 1700000000;
const NOW = () => String(Math.floor(Date.now() / 1000));
const noticeLine = (pinned, latest) =>
  `gitleaks: pinned v${pinned}, latest ${latest} — bump bin/lib/gitleakspin.sh, then re-run bin/init-repo.sh`;

function resolveCmd(name) {
  for (const d of (process.env.PATH || "").split(":")) {
    if (!d) continue;
    const p = join(d, name);
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * Runs a module at an arbitrary path (the shipped copy, not the canonical
 * one) with cwd=dir and a scrubbed tool dir.
 */
const BORING_TOOLS = ["bash", "sh", "date", "sed", "tail", "head", "cat", "mkdir", "mv", "rm", "find", "mktemp", "sleep", "touch", "uname", "dirname", "grep"];

function linkTool(binDir, t) {
  const real = resolveCmd(t);
  if (!real) return;
  try {
    symlinkSync(real, join(binDir, t));
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
}

const spyScript = (logPath, body) =>
  `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(logPath)}\n${body}`;

function toolSpy(binDir, name, logPath, body) {
  rmSync(join(binDir, name), { force: true });
  writeFileSync(join(binDir, name), spyScript(logPath, body), { mode: 0o755 });
}

function sleepSpy(binDir, logPath) {
  toolSpy(binDir, "sleep", logPath, `exec ${JSON.stringify(resolveCmd("sleep"))} "$@"\n`);
}

function dateSpy(binDir, logPath, epoch) {
  toolSpy(
    binDir,
    "date",
    logPath,
    `if [[ "$1" == '+%s' ]]; then printf '%s\\n' ${epoch}; else exec ${JSON.stringify(resolveCmd("date"))} "$@"; fi\n`,
  );
}

function linkBoringTools(binDir) {
  BORING_TOOLS.forEach((t) => linkTool(binDir, t));
}

function moduleHarnessStandalone(modulePath, dir) {
  const tools = join(dir, "tools-standalone");
  mkdirSync(tools, { recursive: true });
  mkdirSync(join(dir, "home"), { recursive: true });
  linkBoringTools(tools);
  return {
    run: (script) =>
      spawnSync(BASH, ["-c", `set -euo pipefail\nsource ${JSON.stringify(modulePath)}\n${script}`], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PATH: tools, HOME: join(dir, "home"), GL_LOG: join(dir, "gl.log") },
      }),
  };
}

function seedCache(dir, attempt, latest) {
  const p = join(dir, CACHE_REL);
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  let body = `attempt=${attempt}\n`;
  if (latest !== null) body += `latest=${latest}\n`;
  writeFileSync(p, body);
  return p;
}

const cacheBody = (dir) => {
  const p = join(dir, CACHE_REL);
  return existsSync(p) ? readFileSync(p, "utf8") : null;
};

const logAll = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((l) => l !== "") : []);

const napCount = (harness, bound) => logAll(harness.sleepLog).filter((line) => line === bound).length;

const logLines = (path, needle) => {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((l) => l.includes(needle));
};

/**
 * A scrubbed-PATH module harness: the tool dir carries symlinks to the
 * boring coreutils only — no gh, no curl, no timeout(1) — so every network
 * and bounding behavior must come from the stubs this suite writes. Runs the
 * given script with cwd=dir (the cache's default relative path resolves
 * there) under set -euo pipefail, so a non-zero from any gitleakspin call
 * fails the wrapper and shows up as a non-zero status.
 */
function moduleHarness({ stubs = [], env = {}, now = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gitleakspin-unit-"));
  mkdirSync(join(dir, "bin", "lib"), { recursive: true });
  mkdirSync(join(dir, ".sandcastle"), { recursive: true });
  mkdirSync(join(dir, "home"), { recursive: true });
  const binDir = join(dir, "tools");
  mkdirSync(binDir, { recursive: true });
  linkBoringTools(binDir);
  stubs.forEach(([name, body]) => {
    writeFileSync(join(binDir, name), body, { mode: 0o755 });
  });
  const sleepLog = join(dir, "sleep.log");
  sleepSpy(binDir, sleepLog);
  if (now !== null) dateSpy(binDir, join(dir, "date.log"), now);
  copyFileSync(MODULE, join(dir, "bin", "lib", "gitleakspin.sh"));
  copyFileSync(resolve(ROOT, "bin", "lib", "boundedrun.sh"), join(dir, "bin", "lib", "boundedrun.sh"));
  const h = {
    dir,
    ghLog: join(dir, "gh.log"),
    glLog: join(dir, "gl.log"),
    sleepLog,
    env: () => ({
      ...process.env,
      PATH: binDir,
      HOME: join(dir, "home"),
      GH_LOG: join(dir, "gh.log"),
      GL_LOG: join(dir, "gl.log"),
      GITLEAKS_PIN_ALLOW_FETCH: "1",
      ...env,
    }),
    run: (script) =>
      spawnSync(BASH, ["-c", `set -euo pipefail\nsource bin/lib/gitleakspin.sh\n${script}`], {
        cwd: dir,
        encoding: "utf8",
        env: h.env(),
      }),
    cleanup: () => removeTree(dir),
  };
  return h;
}

function removeTree(dir, attempts = 40) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (err.code !== "ENOTEMPTY" && err.code !== "ENOENT") throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  rmSync(dir, { recursive: true, force: true });
}

export {
  ROOT, MODULE, BASH, CACHE_REL, FIXED_EPOCH, NOW, noticeLine, resolveCmd, BORING_TOOLS, linkTool, linkBoringTools, sleepSpy, dateSpy,
  moduleHarnessStandalone, seedCache, cacheBody, logLines, logAll, napCount, moduleHarness, removeTree,
};