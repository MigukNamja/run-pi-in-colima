import { test } from "node:test";
import assert from "node:assert/strict";

test("harness runs on a supported node runtime", () => {
  const major = Number(process.version.slice(1).split(".")[0]);
  assert.ok(major >= 21, `node >= 21 required (glob test discovery), got ${process.version}`);
});
