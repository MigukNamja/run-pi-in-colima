/**
 * Seam: bin/lib/test/releasecheckcache.mjs — the release-check cache the pin-freshness probes read:
 * the one writer for the attempt/latest body the gitleakspin and zanitynotice fixtures seed.
 */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function seedReleaseCache(path, attempt, latest) {
  assert(typeof path === "string" && path.length > 0, `seedReleaseCache wrote the release-check cache to ${JSON.stringify(path)}, and an empty path writes a file named after the working directory instead of the cache the probe reads`);
  assert(latest === null || latest === undefined || (typeof latest === "string" && latest.length > 0), `seedReleaseCache carried the latest tag as ${JSON.stringify(latest)}, and an empty one writes a "latest=" line the probe reads as a tag that exists and matches nothing`);
  mkdirSync(dirname(path), { recursive: true });
  let body = `attempt=${attempt}\n`;
  if (latest !== null && latest !== undefined) body += `latest=${latest}\n`;
  writeFileSync(path, body);
  return path;
}
