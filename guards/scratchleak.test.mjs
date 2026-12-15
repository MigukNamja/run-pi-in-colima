import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { cleanEnv } from "./cezarenv.mjs";

function leftover(script) {
  const dir = mkdtempSync(join(tmpdir(), "scratchleak-"));
  const r = spawnSync("node", ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...cleanEnv(), TMPDIR: dir } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return readdirSync(dir);
}

test("a suite using the cezarinstall fixture leaves its TMPDIR empty at exit", () => {
  const left = leftover('const { makeCezarinstallFixture } = await import("./guards/cezarinstall-fixture.mjs"); makeCezarinstallFixture(); makeCezarinstallFixture();');
  assert.deepEqual(left, []);
});

test("scratchDir keeps its directory without the cleanup option and removes it with it", () => {
  const keep = leftover('const { scratchDir } = await import("./harness/lib/tmpsweep.mjs"); scratchDir("keep-");');
  assert.equal(keep.length, 1);
  const gone = leftover('const { scratchDir } = await import("./harness/lib/tmpsweep.mjs"); scratchDir("gone-", { cleanup: true });');
  assert.deepEqual(gone, []);
});
