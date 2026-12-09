import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

export const QUIET_MS = 8000;

export function sessionsDir(fromUrl = import.meta.url) {
  return resolve(dirname(fileURLToPath(fromUrl)), "..", "pi-sessions");
}

export function newestSessionMtimeMs(dir) {
  let newest = 0;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".jsonl")) continue;
    const m = statSync(join(dir, f)).mtimeMs;
    if (m > newest) newest = m;
  }
  return newest;
}

export function isSessionWorking(dir = sessionsDir(), nowMs = Date.now(), quietMs = QUIET_MS) {
  try {
    const newest = newestSessionMtimeMs(dir);
    return newest > 0 && Math.abs(nowMs - newest) < quietMs;
  } catch {
    return false;
  }
}
