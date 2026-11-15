import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRunTopic } from "../src/wsframes.mjs";
import { createRunRecord, transitionRunRecord, writeRunRecord } from "../../orchestrator/src/run-record.mjs";
import {
  RUN_ID,
  ServerFrames,
  assertSubscribeFrame,
  clientFrame,
  closeAll,
  makeSteward,
  readRecord,
  upgrade,
} from "./ws-tail-fixture.mjs";

test("#522 a subscription tails the run record: current state on subscribe, one frame per transition, silence after terminal", async () => {
  const { runsDir, steward } = makeSteward();
  const record = createRunRecord({ runId: RUN_ID, task: "prove the socket" });
  writeRunRecord(runsDir, record);
  const base = `http://127.0.0.1:${(await steward.listen()).port}`;
  let frames = null;
  try {
    frames = new ServerFrames(await upgrade(base));
    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: `run:${RUN_ID}` })));
    assertSubscribeFrame(await frames.next(), record);

    await frames.quiet(3);
    const running = transitionRunRecord(readRecord(runsDir), "running");
    writeRunRecord(runsDir, running);
    const started = await frames.next();
    assert.equal(started.data.status, "running");
    assert.equal(started.data.startedAt, running.startedAt);

    await frames.quiet(3);
    writeRunRecord(runsDir, { ...readRecord(runsDir), updatedAt: new Date().toISOString(), worktree: "/tmp/vito-worktrees/touched" });
    await frames.quiet(3);
    const touched = readRecord(runsDir);
    assert.equal(touched.status, "running");
    assert.notEqual(touched.worktree, undefined);

    await frames.quiet(3);
    const done = transitionRunRecord(readRecord(runsDir), "done", { exitCode: 0 });
    writeRunRecord(runsDir, done);
    const finished = await frames.next();
    assert.equal(finished.data.status, "done");
    assert.equal(finished.data.closedAt, done.closedAt);

    await frames.quiet(3);
  } finally {
    await closeAll(runsDir, steward, frames);
  }
});

test("#522 an unknown run answers one error frame and the tail does not start; a non-run topic is refused", async () => {
  const { runsDir, steward } = makeSteward();
  const base = `http://127.0.0.1:${(await steward.listen()).port}`;
  let frames = null;
  try {
    frames = new ServerFrames(await upgrade(base));
    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: "run:20260101-000000-missing" })));
    const refused = await frames.next();
    assert.deepEqual(refused, { type: "error", topic: "run:20260101-000000-missing", error: "unknown run '20260101-000000-missing'" });
    await frames.quiet(3);

    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: "tracker:watch" })));
    const unknownTopic = await frames.next();
    assert.deepEqual(unknownTopic, { type: "error", topic: "tracker:watch", error: "unknown topic 'tracker:watch'" });
    await frames.quiet(3);
  } finally {
    await closeAll(runsDir, steward, frames);
  }
});

test("#522 unsubscribe stops the tail; a later subscribe starts a fresh one", async () => {
  const { runsDir, steward } = makeSteward();
  writeRunRecord(runsDir, createRunRecord({ runId: RUN_ID, task: "prove the unsubscribe" }));
  const base = `http://127.0.0.1:${(await steward.listen()).port}`;
  let frames = null;
  try {
    frames = new ServerFrames(await upgrade(base));
    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: `run:${RUN_ID}` })));
    await frames.next();
    frames.socket.write(clientFrame(JSON.stringify({ type: "unsubscribe", topic: `run:${RUN_ID}` })));
    await frames.quiet(3);
    writeRunRecord(runsDir, transitionRunRecord(readRecord(runsDir), "running"));
    await frames.quiet(3);

    frames.socket.write(clientFrame(JSON.stringify({ type: "subscribe", topic: `run:${RUN_ID}` })));
    const resumed = await frames.next();
    assert.equal(resumed.data.status, "running");
  } finally {
    await closeAll(runsDir, steward, frames);
  }
});

test("#522 parseRunTopic round-trips the ids the tails subscribe with", () => {
  assert.equal(parseRunTopic(`run:${RUN_ID}`), RUN_ID);
});
