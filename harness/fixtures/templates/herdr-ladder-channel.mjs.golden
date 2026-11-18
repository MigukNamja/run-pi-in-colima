import net from "node:net";
import { BROKER_SOURCE, FALLBACK_SOURCE, PROBE_TIMEOUT_MS, ladderCliRelease, ladderReadMarker } from "./herdr-ladder-wire.mjs";
import { advanceRecoveryCandidacy, ladderEngageFallback, reportFallbackState, resetRecoveryCandidacy } from "./herdr-ladder-tier.mjs";

export function ladderProbeUpstream(socketPath) {
  if (!socketPath) return Promise.resolve(false);
  return new Promise((res) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      try {
        s.destroy();
      } catch {
      }
      res(ok);
    };
    const guard = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
    guard.unref?.();
    const s = net.createConnection(socketPath);
    s.on("connect", () => finish(true));
    s.on("error", () => finish(false));
  });
}

export function ladderApplyMarker(S) {
  const m = ladderReadMarker(S.markerPath);
  if (m === null || m === S.lastMarker) return;
  S.lastMarker = m;
  const state = m.split(/\s+/)[0];
  if (state === "dead") {
    S.markerDead = true;
    S.log("channel marker dead observed (fresh write this run) — the fork's second consecutive failed dial (§5.2 signal 2)");
    ladderEngageFallback(S, "channel-marker");
  } else if (state === "ok") {
    S.markerDead = false;
    S.log("channel marker ok observed (fresh write this run) — the fork's first successful redial (§5.4)");
  }
}

const RECOVERY_RUNGS = [
  (_S, listenerUp) => listenerUp,
  (S) => !S.markerDead,
  (S) => ladderProbeUpstream(S.socketPath),
];

async function brokerHealthy(S, listenerUp) {
  for (const rung of RECOVERY_RUNGS) {
    if (!(await rung(S, listenerUp))) return false;
  }
  return true;
}

async function ladderAdvanceRecovery(S, listenerUp) {
  reportFallbackState(S);
  if (!S.broker) return;
  const healthy = await brokerHealthy(S, listenerUp);
  const now = Date.now();
  if (healthy) advanceRecoveryCandidacy(S, now);
  else resetRecoveryCandidacy(S);
}

export async function ladderTick(S) {
  if (S.stopped || S.ticking) return;
  S.ticking = true;
  try {
    ladderApplyMarker(S);
    let listenerUp = false;
    if (S.broker) {
      listenerUp = S.broker.isListening() ? true : await S.broker.rebind();
    }
    if (S.tier === "broker") {
      return;
    }
    await ladderAdvanceRecovery(S, listenerUp);
  } catch {
  } finally {
    S.ticking = false;
  }
}

export function ladderStop(S) {
  if (S.stopped) return;
  S.stopped = true;
  clearInterval(S.timer);
  ladderCliRelease(S, BROKER_SOURCE);
  ladderCliRelease(S, FALLBACK_SOURCE);
  S.log("ladder stopped — both sources released (spec §5.5)");
}
