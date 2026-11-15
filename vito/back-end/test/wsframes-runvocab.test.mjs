import { test } from "node:test";
import assert from "node:assert/strict";
import { isTerminalStatus, parseRunTopic, runErrorFrame, runEventFrame, runStatusData } from "../src/wsframes.mjs";
import { decodeServerFrame } from "./wsframes-fixture.mjs";

test("#522 parseRunTopic returns the id only for run topics that carry one", () => {
  assert.equal(parseRunTopic("run:20261109-101010-abc123"), "20261109-101010-abc123");
  assert.equal(parseRunTopic("run:"), null);
  assert.equal(parseRunTopic("tracker:watch"), null);
  assert.equal(parseRunTopic(undefined), null);
});

test("#522 a record transition projects onto the run-status frame data", () => {
  const record = {
    id: "20261109-101010-abc123",
    status: "failed",
    task: "ship the cockpit",
    createdAt: "2026-11-09T10:10:10.000Z",
    startedAt: "2026-11-09T10:10:11.000Z",
    closedAt: "2026-11-09T10:12:00.000Z",
    exitReason: "pi exited 1: boom",
    updatedAt: "2026-11-09T10:12:00.000Z",
  };
  assert.deepEqual(runStatusData(record), {
    kind: "run-status",
    id: "20261109-101010-abc123",
    status: "failed",
    startedAt: "2026-11-09T10:10:11.000Z",
    closedAt: "2026-11-09T10:12:00.000Z",
    exitReason: "pi exited 1: boom",
    updatedAt: "2026-11-09T10:12:00.000Z",
  });
  const open = { id: "20261109-101010-abc123", status: "running", startedAt: "2026-11-09T10:10:11.000Z" };
  assert.deepEqual(runStatusData(open), {
    kind: "run-status",
    id: "20261109-101010-abc123",
    status: "running",
    startedAt: "2026-11-09T10:10:11.000Z",
    closedAt: null,
    exitReason: null,
    updatedAt: null,
  });
});

test("#522 a transition encodes into the socket's event vocabulary", () => {
  const record = {
    id: "20261109-101010-abc123",
    status: "running",
    startedAt: "2026-11-09T10:10:11.000Z",
    updatedAt: "2026-11-09T10:10:12.000Z",
  };
  const frame = decodeServerFrame(runEventFrame("run:20261109-101010-abc123", record));
  assert.equal(frame.opcode, 0x1);
  assert.deepEqual(JSON.parse(frame.payload.toString("utf8")), {
    type: "event",
    topic: "run:20261109-101010-abc123",
    data: {
      kind: "run-status",
      id: "20261109-101010-abc123",
      status: "running",
      startedAt: "2026-11-09T10:10:11.000Z",
      closedAt: null,
      exitReason: null,
      updatedAt: "2026-11-09T10:10:12.000Z",
    },
  });
});

test("#522 an error frame carries the topic it failed for", () => {
  const frame = decodeServerFrame(runErrorFrame("run:nope", "unknown run 'nope'"));
  assert.deepEqual(JSON.parse(frame.payload.toString("utf8")), { type: "error", topic: "run:nope", error: "unknown run 'nope'" });
});

test("#522 only the orchestrator's terminal statuses end a tail", () => {
  assert.deepEqual(["done", "failed", "cancelled"].filter((status) => !isTerminalStatus(status)), []);
  assert.deepEqual(["queued", "running", "waiting", "review"].filter((status) => isTerminalStatus(status)), []);
});
