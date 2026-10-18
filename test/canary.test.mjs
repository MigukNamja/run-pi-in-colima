// Canary: proves the offline harness works — node's built-in test runner
// (zero dependencies) discovers and runs files in test/, and failures
// propagate as a non-zero exit. Offline by construction: no keys, no daemon.
// Known coupling (accepted): `npm test`'s glob discovery needs node >= 21;
// this repo's documented runtime is node 22 (images pin node:22-bookworm).
import { test } from "node:test";
import assert from "node:assert/strict";

test("harness runs on a supported node runtime", () => {
  // Assert the suite's REAL floor (review finding): `node --test` glob
  // positionals need node >= 21 and these files use import.meta.dirname
  // (>= 20.11). The repo's documented runtime is node 22 (node:22-bookworm
  // images); on 18–20 `npm test` itself fails, so the assertion must match
  // the floor its own header documents.
  const major = Number(process.version.slice(1).split(".")[0]);
  assert.ok(major >= 21, `node >= 21 required (glob test discovery), got ${process.version}`);
});
