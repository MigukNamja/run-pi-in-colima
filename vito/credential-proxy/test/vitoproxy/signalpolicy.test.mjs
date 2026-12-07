import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { RUN_SIGNAL_POLICY } from "../../src/vitoproxy/vitoproxy-run.mjs";
import { armSignalPolicy } from "../../../../afk-run/src/signalpolicy.mjs";

const fakeProc = () => {
  const p = new EventEmitter();
  p.pid = 4242;
  p.killed = [];
  p.kill = (pid, sig) => p.killed.push([pid, sig]);
  return p;
};

test("#1410 the vitoproxy run arm declares its table row: INT/TERM/HUP, disarm, always re-raise", () => {
  assert.deepEqual(RUN_SIGNAL_POLICY, {
    signals: ["SIGINT", "SIGTERM", "SIGHUP"],
    once: true,
    disarm: true,
    deferred: false,
    reraise: "always",
    exitCodes: {},
  });
});

test("#1410 the run row composes through the engine: one cleanup, disarmed, re-raised on the injected proc — even on a bare emit", () => {
  const proc = fakeProc();
  let cleaned = 0;
  armSignalPolicy({ ...RUN_SIGNAL_POLICY, steps: [() => cleaned++], target: proc });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) assert.equal(proc.listenerCount(sig), 1, sig);
  proc.emit("SIGINT", "SIGINT");
  proc.emit("SIGINT", "SIGINT");
  assert.equal(cleaned, 1, "the once guard runs the cleanup exactly once");
  assert.deepEqual(proc.killed, [[4242, "SIGINT"]], "the re-raise goes to the injected proc, once");
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) assert.equal(proc.listenerCount(sig), 0, sig);
  proc.emit("SIGTERM");
  assert.equal(cleaned, 1);
  assert.deepEqual(proc.killed, [[4242, "SIGINT"]], "the once guard also swallows a bare second emit");
});
