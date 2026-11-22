import { test } from "node:test";
import assert from "node:assert/strict";
import { Supervisor } from "../src/supervisor.mjs";
import { existsSync, join, makeSetup, readFileSync, sink, waitFor } from "./supervisor-fixture.mjs";

test("a restarted steward fails the orphaned run as interrupted without signalling its child", async () => {
  const { supervisor: old, runsDir, exits } = makeSetup({ mode: "hang" });
  const id = old.start("orphan me");
  const recordPath = join(runsDir, id, "record.json");
  await waitFor(() => existsSync(recordPath) && JSON.parse(readFileSync(recordPath, "utf8")).status === "running", "the child to be running");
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
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(old.activeRunId, id);
    assert.deepEqual(exits, []);
  } finally {
    await fresh.dispose();
    await old.dispose();
  }
});
