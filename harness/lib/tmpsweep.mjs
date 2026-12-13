import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const STALE_MS = 60 * 60 * 1000;

export function sweepStale(prefix, { dir = tmpdir(), maxAgeMs = STALE_MS, now = Date.now() } = {}) {
  assert(prefix?.length > 0, `sweepStale removed every entry of ${JSON.stringify(dir)} starting with ${JSON.stringify(prefix)}, and an empty prefix matches all of them — a sweep run with no prefix deletes the live fixtures of every other suite sharing that directory`);
  assert(Number.isFinite(maxAgeMs) && maxAgeMs >= 0, `sweepStale removed the entries of ${JSON.stringify(dir)} older than ${JSON.stringify(maxAgeMs)} milliseconds, and a negative age makes every fixture older than it — the sweep deletes the run's own working directories`);
  let removed = 0;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith(prefix)) continue;
    try {
      const path = join(dir, name);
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
  assert(prefix?.length > 0, `scratchDir made a directory for ${JSON.stringify(prefix)} under ${JSON.stringify(opts.dir)}, and mkdtemp with an empty prefix names it after the prefix alone — two suites sharing that directory would collide on the same name and one would write into the other's scratch`);
  sweepStale(prefix, opts);
  const path = mkdtempSync(join(opts.dir ?? tmpdir(), prefix));
  assert(existsSync(path), `scratchDir made ${JSON.stringify(path)} and it is not there, and every caller writes its fixture into that directory — the suite would fail on the first write with ENOENT rather than on the behaviour under test`);
  if (opts.cleanup) process.on("exit", () => rmSync(path, { recursive: true, force: true }));
  return path;
}
