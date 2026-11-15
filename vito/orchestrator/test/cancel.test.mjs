import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSpawnArgs } from "../spawn-one.mjs";
import {
  dropSignalHandlersAddedSince,
  installCancelHandlers,
  makeAbort,
  requestAbort,
  signalListenerSnapshot,
} from "../src/spawn-cancel.mjs";
import { cancelIfLive, createRunRecord } from "../src/run-record.mjs";

test("parseSpawnArgs accepts a container-name safe --run-id and refuses the rest", () => {
  assert.equal(parseSpawnArgs(["task", "--run-id", "20261109-120000-ab12"]).runId, "20261109-120000-ab12");
  assert.equal(parseSpawnArgs(["task", "--run-id", "v1_2.3-x"]).runId, "v1_2.3-x");
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "../escape"]), /not container-name safe/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", "-lead"]), /not container-name safe/);
  assert.throws(() => parseSpawnArgs(["task", "--run-id", ""]), /--run-id needs a value/);
});

test("requestAbort is idempotent and the handlers stop the sandbox once", () => {
  const abort = makeAbort();
  let stops = 0;
  abort.stopSandbox = () => { stops += 1; };
  const detach = installCancelHandlers(abort);
  process.emit("SIGTERM");
  assert.equal(abort.requested, true);
  assert.equal(stops, 1);
  process.emit("SIGINT");
  process.emit("SIGTERM");
  assert.equal(stops, 1);
  detach();
  process.emit("SIGTERM");
  assert.equal(stops, 1);
});

test("cancelIfLive closes live records and leaves terminal ones alone", () => {
  const base = { id: "r1", task: "t", createdAt: "2026-11-09T00:00:00Z" };
  const queued = createRunRecord({ runId: "r1", task: "t", createdAt: base.createdAt });
  const cancelled = cancelIfLive(queued, { exitReason: "cancelled" });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.exitReason, "cancelled");
  assert.ok(cancelled.closedAt);
  const done = { ...cancelled, status: "done", closedAt: "2026-11-09T01:00:00Z" };
  assert.equal(cancelIfLive(done), done);
});

test("signal listeners added while the sandbox is built are dropped; earlier ones are kept", () => {
  const abort = makeAbort();
  const preexisting = () => {};
  const foreign = () => process.exit(1);
  process.on("SIGTERM", preexisting);
  const detach = installCancelHandlers(abort);
  try {
    const snapshot = signalListenerSnapshot();
    process.on("SIGTERM", foreign);
    process.on("SIGINT", foreign);
    assert.equal(dropSignalHandlersAddedSince(snapshot, abort), 2);
    assert.equal(process.listeners("SIGTERM").includes(foreign), false);
    assert.equal(process.listeners("SIGINT").includes(foreign), false);
    assert.equal(process.listeners("SIGTERM").includes(preexisting), true);
    assert.equal(process.listeners("SIGTERM").includes(abort.signalHandler), true);
  } finally {
    detach();
    process.removeListener("SIGTERM", preexisting);
    process.removeListener("SIGINT", foreign);
  }
  assert.equal(dropSignalHandlersAddedSince(signalListenerSnapshot(), makeAbort()), 0);
});

test("the cancel handler closes the record, removes the container, then the proxy network", () => {
  const abort = makeAbort();
  const order = [];
  abort.onCancel = () => order.push("record");
  abort.stopSandbox = () => order.push("stop");
  abort.stopSandboxSync = () => order.push("rm-f");
  abort.stopProxy = () => order.push("proxy");
  const detach = installCancelHandlers(abort);
  try {
    process.emit("SIGTERM");
  } finally {
    detach();
  }
  assert.deepEqual(order, ["record", "stop", "rm-f", "proxy"]);
});
