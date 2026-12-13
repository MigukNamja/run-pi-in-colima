import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

export const QUIET_MS = 8000;

export function sessionsDir(fromUrl = import.meta.url) {
  assert(typeof fromUrl === "string", `sessionsDir resolves ${typeof fromUrl} down to a directory, and the only caller passes a module URL import.meta.url is handed verbatim`);
  const dir = resolve(dirname(fileURLToPath(fromUrl)), "..", "pi-sessions");
  assert(dir.startsWith("/") && dir.endsWith("pi-sessions"), `sessionsDir resolved ${JSON.stringify(dir)}, and the sandbox writes its transcripts into an absolute directory named pi-sessions beside src`);
  return dir;
}

export function newestSessionMtimeMs(dir) {
  assert(typeof dir === "string", `newestSessionMtimeMs reads ${typeof dir}, and isSessionWorking hands it the resolved sessions directory or a caller-supplied one`);
  let newest = 0;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".jsonl")) continue;
    const m = statSync(join(dir, f)).mtimeMs;
    if (m > newest) newest = m;
  }
  assert(Number.isFinite(newest), `newestSessionMtimeMs answered ${JSON.stringify(newest)}, and isSessionWorking compares this value against the clock to date the session`);
  return newest;
}

export function isSessionWorking(dir = sessionsDir(), nowMs = Date.now(), quietMs = QUIET_MS) {
  assert(typeof quietMs === "number", `isSessionWorking measures freshness over ${quietMs}ms, and the quiet window it compares the newest mtime against is always a number`);
  try {
    const newest = newestSessionMtimeMs(dir);
    const working = newest > 0 && Math.abs(nowMs - newest) < quietMs;
    assert(typeof working === "boolean", `isSessionWorking answered ${typeof working}, and the TUI reads a strict boolean to pick its title`);
    return working;
  } catch {
    return false;
  }
}
