import { test } from "node:test";
import assert from "node:assert/strict";
import { Supervisor } from "../src/supervisor.mjs";
import { existsSync, join, makeSetup, readFileSync, sink } from "./supervisor-fixture.mjs";

test("a restarted steward fails the orphaned run as interrupted without signalling its child", async () => {
  const { supervisor: old, runsDir, exits, out } = makeSetup({ mode: "hang" });
  const id = old.start("orphan me");
  await out.until(`fake child up for ${id}`);
  const fresh = new Supervisor({
    runsDir,
    spawnOnePath: "unused",
    repoRoot: runsDir,
    command: process.execPath,
    preflight: () => {},
    out: sink(),
    err: sink(),
  });
  try {
    assert.deepEqual(fresh.reconcile(), [id]);
    const record = JSON.parse(readFileSync(join(runsDir, id, "record.json"), "utf8"));
    assert.equal(record.status, "failed");
    assert.match(record.exitReason, /^interrupted: /);
    const pid = Number(readFileSync(join(runsDir, id, "pid"), "utf8"));
    assert.ok(Number.isInteger(pid) && pid > 0, "the child published a real pid before announcing itself");
    assert.doesNotThrow(() => process.kill(pid, 0), "the orphan's child is still alive");
    assert.equal(existsSync(join(runsDir, id, "signalled")), false, "the child recorded no signal");
    assert.equal(old.activeRunId, id);
    assert.deepEqual(exits, []);
  } finally {
    await fresh.dispose();
    await old.dispose();
  }
});
