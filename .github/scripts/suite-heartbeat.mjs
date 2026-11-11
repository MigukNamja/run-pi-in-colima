import { clearInterval, setInterval } from "node:timers";

const DEFAULT_HEARTBEAT_SECS = 15;

export function heartbeatSecs(env) {
  const raw = Number(env?.SUITE_HEARTBEAT_SECS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HEARTBEAT_SECS;
}

export function startSuiteHeartbeat({ write, compose, intervalSecs }) {
  const everyMs = (intervalSecs ?? heartbeatSecs(process.env)) * 1000;
  const startedAt = Date.now();
  let pending = 0;
  const timer = setInterval(() => {
    if (pending === 0) return;
    write(compose(Math.round((Date.now() - startedAt) / 1000), pending));
    pending = 0;
  }, everyMs);
  timer.unref();
  return {
    observe: (bytes) => {
      pending += bytes;
    },
    stop: () => {
      clearInterval(timer);
    },
  };
}
