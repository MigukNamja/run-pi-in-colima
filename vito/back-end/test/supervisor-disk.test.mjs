import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Supervisor } from "../src/supervisor.mjs";
import { assertDiskFloor, diskFloorBytes, readVolume } from "../src/supervisor-disk.mjs";

const GIB = 1024 ** 3;

test("#965 the floor is min(1 GiB, 2% of the volume)", () => {
  assert.equal(diskFloorBytes(100 * GIB), GIB);
  assert.equal(diskFloorBytes(10 * GIB), 0.2 * GIB);
});

test("#965 a spawn below the floor is refused with a message naming retention", () => {
  const supervisor = new Supervisor({
    runsDir: mkdtempSync(join(tmpdir(), "steward-disk-")),
    repoRoot: "/repo",
    preflight: () => {},
    readVolumeImpl: () => ({ freeBytes: GIB / 2, totalBytes: 100 * GIB }),
  });
  assert.throws(() => supervisor.start("task"), (e) => {
    assert.equal(e.status, 507);
    assert.match(e.message, /retention/);
    assert.match(e.message, /\.runs\//);
    return true;
  });
});

test("#965 a spawn at or above the floor passes, and an unreadable volume does not block", () => {
  assert.doesNotThrow(() => assertDiskFloor("/x", () => ({ freeBytes: GIB, totalBytes: 100 * GIB })));
  assert.doesNotThrow(() => assertDiskFloor("/x", () => { throw new Error("nope"); }));
  const v = readVolume(tmpdir());
  assert.ok(v.totalBytes > 0);
});
