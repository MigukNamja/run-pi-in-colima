import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { LIFECYCLE_SIGNAL_POLICY, installSignalTeardown } from "../../src/proxylifecycle/proxylifecycle-lifecycle.mjs";
import { armSignalPolicy } from "../../src/proxylifecycle/proxylifecycle-signalpolicy.mjs";

const fakeTarget = () => {
  const t = new EventEmitter();
  t.pid = 77;
  t.exits = [];
  t.exit = (code) => t.exits.push(code);
  return t;
};

const settle = () => new Promise((r) => setImmediate(r));

test("#1410 the lifecycle arm declares its table row: INT/TERM per-signal deferred, SIGHUP exits 129", () => {
  assert.deepEqual(LIFECYCLE_SIGNAL_POLICY, {
    signals: ["SIGINT", "SIGTERM", "SIGHUP"],
    once: "per-signal",
    disarm: false,
    deferred: true,
    reraise: "none",
    exitCodes: { SIGHUP: 129 },
  });
});

test("#1410 the lifecycle row composes through the engine — a rejecting teardown still exits 129", async () => {
  const t = fakeTarget();
  armSignalPolicy({ ...LIFECYCLE_SIGNAL_POLICY, steps: [() => Promise.reject(new Error("docker gone"))], target: t });
  t.emit("SIGHUP", "SIGHUP");
  assert.deepEqual(t.exits, [], "the deferred exit waits for the teardown");
  await settle();
  assert.deepEqual(t.exits, [129]);
});

function stubbedExits() {
  const realExit = process.exit;
  const exits = [];
  const torn = { count: 0 };
  process.exit = (code) => exits.push(code);
  return {
    exits,
    torn,
    teardown: async () => {
      torn.count++;
    },
    restore: () => {
      process.exit = realExit;
      for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.removeAllListeners(sig);
    },
  };
}

test("#1410 installSignalTeardown arms the row: SIGHUP exits 129 after the teardown settles, and a later INT re-runs the teardown without an exit", async () => {
  const stub = stubbedExits();
  const { exits, torn, restore } = stub;
  try {
    installSignalTeardown(stub.teardown, {});
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) assert.equal(process.listenerCount(sig), 1, sig);
    process.emit("SIGHUP", "SIGHUP");
    assert.deepEqual(exits, [], "the deferred exit waits for the teardown to settle");
    await settle();
    assert.deepEqual(exits, [129]);
    assert.equal(torn.count, 1);
    process.emit("SIGINT", "SIGINT");
    await settle();
    assert.equal(torn.count, 2, "the once guard is per signal — the hangup does not spend the interrupt");
    assert.deepEqual(exits, [129], "INT declares no exit code");
  } finally {
    restore();
  }
});

test("#1410 an interrupt first does not swallow a later hangup: INT runs the teardown, then SIGHUP still exits 129", async () => {
  const stub = stubbedExits();
  const { exits, torn, restore } = stub;
  try {
    installSignalTeardown(stub.teardown, {});
    process.emit("SIGINT", "SIGINT");
    assert.equal(torn.count, 1);
    await settle();
    assert.deepEqual(exits, [], "the interrupt runs the deferred teardown without an exit");
    process.emit("SIGHUP", "SIGHUP");
    await settle();
    assert.equal(torn.count, 2, "the hangup tears down independently of the interrupt");
    assert.deepEqual(exits, [129], "the hangup exit is a liveness guarantee, not spent by an earlier signal");
  } finally {
    restore();
  }
});

test("#1410 INT and TERM run the deferred teardown without an exit", async () => {
  const stub = stubbedExits();
  const { exits, torn, restore } = stub;
  try {
    installSignalTeardown(stub.teardown, {});
    process.emit("SIGINT", "SIGINT");
    assert.equal(torn.count, 1);
    await settle();
    assert.deepEqual(exits, [], "INT and TERM carry no exit code — the handler returns and the process lives on");
    process.emit("SIGINT", "SIGINT");
    await settle();
    assert.equal(torn.count, 1, "the per-signal once guard swallows a second interrupt");
  } finally {
    restore();
  }
});

test("#1410 noSignalHandlers leaves the process untouched", () => {
  installSignalTeardown(() => {}, { noSignalHandlers: true });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) assert.equal(process.listenerCount(sig), 0, sig);
});

function targetThatRecordsKills() {
  const t = fakeTarget();
  t.killed = [];
  t.kill = (pid, sig) => t.killed.push([pid, sig]);
  assert.equal(typeof t.kill, "function", "the fake target can answer a re-raise");
  return t;
}

test("#1410 the lifecycle row's copy answers the axis the lifecycle arm does not select — a non-deferred exit runs inline", () => {
  const t = targetThatRecordsKills();
  armSignalPolicy({ signals: ["SIGTERM"], steps: [], exitCodes: { SIGTERM: 143 }, target: t });
  t.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(t.exits, [143], "a non-deferred exit runs inline");
  assert.deepEqual(t.killed, [], "a row that selects no re-raise leaves the target alone");
});

test("#1410 the lifecycle row's copy re-raises the signal to the target's own pid", () => {
  const t = targetThatRecordsKills();
  armSignalPolicy({ signals: ["SIGTERM"], steps: [], reraise: "always", target: t });
  t.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(t.killed, [[77, "SIGTERM"]], "the re-raise reaches the target's own pid");
  assert.deepEqual(t.exits, [], "a re-raising row declares no exit of its own");
});
