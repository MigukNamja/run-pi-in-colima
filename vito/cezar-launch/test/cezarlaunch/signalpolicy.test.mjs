import { test } from "node:test";
import assert from "node:assert/strict";
import { LAUNCH_SIGNAL_POLICY } from "../../src/cezarlaunch/cezarlaunch-launch.mjs";
import { armSignalPolicy } from "../../../../afk-run/src/signalpolicy.mjs";
import { fakeSignalTarget } from "../../../../harness/lib/fakesignaltarget.mjs";

test("#1410 the launch arm declares its table row: INT/TERM/HUP, disarm, re-raise only when last", () => {
  assert.deepEqual(LAUNCH_SIGNAL_POLICY, {
    signals: ["SIGINT", "SIGTERM", "SIGHUP"],
    once: true,
    disarm: true,
    deferred: false,
    reraise: "last",
    exitCodes: {},
  });
});

test("#1410 the launch row composes through the engine: disarmed before the teardown, re-raised only into the default disposition", () => {
  const crowded = fakeSignalTarget(77);
  crowded.on("SIGINT", () => {});
  let armedAtTeardown = -1;
  let ran = 0;
  armSignalPolicy({ ...LAUNCH_SIGNAL_POLICY, steps: [() => { ran++; armedAtTeardown = crowded.listenerCount("SIGINT"); }], target: crowded });
  crowded.emit("SIGINT", "SIGINT");
  crowded.emit("SIGINT", "SIGINT");
  assert.equal(ran, 1);
  assert.equal(armedAtTeardown, 1, "the arm disarms itself before the teardown step runs");
  assert.deepEqual(crowded.killed, [], "the proxy's own listener is still there — the signal keeps its disposition");

  const alone = fakeSignalTarget(77);
  armSignalPolicy({ ...LAUNCH_SIGNAL_POLICY, steps: [() => {}], target: alone });
  alone.emit("SIGINT", "SIGINT");
  assert.deepEqual(alone.killed, [[77, "SIGINT"]], "with no other listener the signal is re-raised into the default disposition");
});
