import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeSetup, waitFor } from "./supervisor-fixture.mjs";

test("cancel signals the child's group once, then escalates to SIGKILL", async () => {
  const { supervisor, runsDir, exits } = makeSetup({ mode: "stubborn", termGraceMs: 60 });
  const id = supervisor.start("stubborn task");
  await waitFor(() => existsSync(join(runsDir, id, "record.json")), "the child to be up");
  const result = supervisor.cancel(id);
  assert.deepEqual(result, { id, signal: "SIGTERM" });
  assert.throws(() => supervisor.cancel(id), (e) => e.status === 409 && /already signalled/.test(e.message));
  await waitFor(() => !supervisor.activeRunId, "the SIGKILL to land");
  assert.deepEqual(exits, [id]);
});

test("cancel refuses unknown and foreign runs", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "hang" });
  try {
    assert.throws(() => supervisor.cancel("20261109-000000-zzzz"), (e) => e.status === 404 && /unknown run/.test(e.message));
    mkdirSync(join(runsDir, "20261109-000000-ffff"), { recursive: true });
    writeFileSync(join(runsDir, "20261109-000000-ffff", "record.json"), "{}");
    assert.throws(() => supervisor.cancel("20261109-000000-ffff"), (e) => e.status === 409 && /not a child of this steward/.test(e.message));
  } finally {
    await supervisor.dispose();
  }
});

test("cancel of a child that already exited falls through to the record check", async () => {
  const { supervisor, runsDir } = makeSetup({ mode: "ok" });
  const id = supervisor.start("quick");
  await waitFor(() => !supervisor.activeRunId, "the child to exit");
  assert.throws(() => supervisor.cancel(id), (e) => e.status === 409 && /not a child of this steward/.test(e.message));
  assert.ok(join(runsDir, id));
});

test("dispose terminates a live child and returns when it is gone", async () => {
  const { supervisor } = makeSetup({ mode: "term-exit", shutdownGraceMs: 300 });
  supervisor.start("shutdown me");
  await waitFor(() => supervisor.activeRunId !== null, "the child to start");
  const startedAt = Date.now();
  await supervisor.dispose();
  assert.equal(supervisor.activeRunId, null);
  assert.ok(Date.now() - startedAt < 2500);
  await supervisor.dispose();
});

test("dispose with no live child returns immediately", async () => {
  const { supervisor } = makeSetup();
  const startedAt = Date.now();
  await supervisor.dispose();
  assert.ok(Date.now() - startedAt < 100);
});
