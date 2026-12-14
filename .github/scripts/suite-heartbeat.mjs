import assert from "node:assert/strict";
import { clearInterval, setInterval } from "node:timers";

const DEFAULT_HEARTBEAT_SECS = 15;

export function heartbeatSecs(env) {
  const raw = Number(env?.SUITE_HEARTBEAT_SECS);
  const secs = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HEARTBEAT_SECS;
  assert(Number.isFinite(secs), `SUITE_HEARTBEAT_SECS=${JSON.stringify(env?.SUITE_HEARTBEAT_SECS)} resolved the beat to ${secs}; both runners multiply it by 1000 and hand it to setInterval, and an interval that is not a number is never scheduled, so a wedged shard prints nothing at all`);
  assert(secs > 0, `SUITE_HEARTBEAT_SECS=${JSON.stringify(env?.SUITE_HEARTBEAT_SECS)} resolved the beat to ${secs}; node clamps a non-positive interval to 1ms, so a bad value turns the beat into a timer that fires as fast as the event loop turns and buries the TAP under progress lines`);
  return secs;
}

export function startSuiteHeartbeat({ write, compose, composeQuiet, intervalSecs }) {
  assert(typeof write === "function", `startSuiteHeartbeat hands every composed line to write as ${typeof write}; the caller prints it on stderr, and a handler that is not a function throws inside the timer interval and takes the runner down with the shard it was reporting on`);
  assert(typeof compose === "function", `startSuiteHeartbeat builds each line with compose as ${typeof compose}; the line is the only evidence a live run left while it is live, and a composer that is not a function throws on the first tick that has progress to report`);
  const everyMs = (intervalSecs ?? heartbeatSecs(process.env)) * 1000;
  assert(Number.isFinite(everyMs) && everyMs > 0, `the beat is every ${everyMs}ms, from intervalSecs ${JSON.stringify(intervalSecs)} and SUITE_HEARTBEAT_SECS ${JSON.stringify(process.env.SUITE_HEARTBEAT_SECS)}; setInterval scales a non-positive or non-finite period to nothing and the run goes quiet exactly when it most needs a line`);
  const startedAt = performance.now();
  let pending = 0;
  let lastBytesAt = startedAt;
  const timer = setInterval(() => {
    const elapsed = Math.round((performance.now() - startedAt) / 1000);
    if (pending > 0) {
      write(compose(elapsed, pending));
      pending = 0;
      return;
    }
    if (composeQuiet) write(composeQuiet(elapsed, Math.round((performance.now() - lastBytesAt) / 1000)));
  }, everyMs);
  timer.unref();
  return {
    observe: (bytes) => {
      pending += bytes;
      lastBytesAt = performance.now();
    },
    stop: () => {
      clearInterval(timer);
    },
  };
}
