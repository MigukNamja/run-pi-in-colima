// Canary: proves the offline harness works — node's built-in test runner
// (zero dependencies) discovers and runs files in test/, and failures
// propagate as a non-zero exit. Offline by construction: no keys, no daemon.
// Known coupling (accepted): `npm test`'s glob discovery needs node >= 21;
// this repo's documented runtime is node 22 (images pin node:22-bookworm).
import { test } from "node:test";
import assert from "node:assert/strict";

test("harness runs on a supported node runtime", () => {
  // node:test requires >= 18; the repo's images and tooling pin node 22
  // (node:22-bookworm, host 22.x). Floor kept loose so the suite runs on
  // any reasonably current host node.
  const major = Number(process.version.slice(1).split(".")[0]);
  assert.ok(major >= 18, `node >= 18 required, got ${process.version}`);
});
