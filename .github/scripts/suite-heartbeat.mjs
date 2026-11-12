import { clearInterval, setInterval } from "node:timers";

const DEFAULT_HEARTBEAT_SECS = 15;

export function heartbeatSecs(env) {
  const raw = Number(env?.SUITE_HEARTBEAT_SECS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HEARTBEAT_SECS;
}

export function startSuiteHeartbeat({ write, compose, composeQuiet, intervalSecs }) {
  const everyMs = (intervalSecs ?? heartbeatSecs(process.env)) * 1000;
  const startedAt = Date.now();
  let pending = 0;
  let lastBytesAt = startedAt;
  const timer = setInterval(() => {
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    if (pending > 0) {
      write(compose(elapsed, pending));
      pending = 0;
      return;
    }
    if (composeQuiet) write(composeQuiet(elapsed, Math.round((Date.now() - lastBytesAt) / 1000)));
  }, everyMs);
  timer.unref();
  return {
    observe: (bytes) => {
      pending += bytes;
      lastBytesAt = Date.now();
    },
    stop: () => {
      clearInterval(timer);
    },
  };
}
