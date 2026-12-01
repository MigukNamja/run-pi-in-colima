import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const STALE_MS = 60 * 60 * 1000;

export function sweepStale(prefix, { dir = tmpdir(), maxAgeMs = STALE_MS, now = Date.now() } = {}) {
  let removed = 0;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs <= maxAgeMs) continue;
      rmSync(path, { recursive: true, force: true });
      removed += 1;
    } catch {
      continue;
    }
  }
  return removed;
}

export function scratchDir(prefix, opts = {}) {
  sweepStale(prefix, opts);
  const path = mkdtempSync(join(opts.dir ?? tmpdir(), prefix));
  if (opts.cleanup) process.on("exit", () => rmSync(path, { recursive: true, force: true }));
  return path;
}
